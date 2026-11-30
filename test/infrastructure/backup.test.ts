import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { backup } from '../../scripts/backup.ts';
import { restore } from '../../scripts/restore.ts';
import { createMinigit } from '../../src/bootstrap.ts';
import { loadConfig } from '../../src/infrastructure/config/config.ts';
import { acquireDataLock } from '../../src/infrastructure/config/data-lock.ts';
import { loadSecrets } from '../../src/infrastructure/config/secrets.ts';
import { runGit } from '../../src/infrastructure/out/git/run-git.ts';
import { LocalConnector } from '../support/local-connector.ts';

describe('copias de seguridad', () => {
  let tmp: string;
  const remotes = { github: '', gitlab: '' };
  const git = (cwd: string, ...args: string[]) => runGit(args, { cwd });
  const opened: { close(): void }[] = [];

  const start = async (dataDir: string) => {
    const config = loadConfig({ MINIGIT_PORT: '4000', MINIGIT_DATA_DIR: dataDir }, tmp);
    const secrets = await loadSecrets(config);
    const minigit = createMinigit({
      config,
      secrets,
      gitProtocols: ['file'],
      connectors: [new LocalConnector('github', 'GitHub'), new LocalConnector('gitlab', 'GitLab')],
    });
    opened.push(minigit);
    await minigit.app.recoverInterrupted.execute();
    return { ...minigit, secrets };
  };

  before(async () => {
    tmp = await mkdtemp(path.join(tmpdir(), 'minigit copias '));
    await writeFile(path.join(tmp, 'gitconfig'), '[user]\n\tname = x\n\temail = x@x\n');
    Object.assign(process.env, { GIT_CONFIG_GLOBAL: path.join(tmp, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1' });
    for (const p of ['github', 'gitlab'] as const) {
      remotes[p] = path.join(tmp, 'r', `${p}.git`);
      await git(tmp, 'init', '-q', '--bare', '--initial-branch=main', remotes[p]);
    }
  });

  after(async () => {
    for (const m of opened) m.close();
    await rm(tmp, { recursive: true, force: true });
  });

  it('copia y restaura espejos, estado, secretos y repositorios completos', async () => {
    const original = await start('datos');
    await original.app.registerMirror.execute({ name: 'demo', targets: [{ platform: 'github', remote: remotes.github }, { platform: 'gitlab', remote: remotes.gitlab }] });
    await original.app.registerMirror.execute({
      name: 'vacio',
      targets: [{ platform: 'github', remote: path.join(tmp, 'r', 'x.git') }, { platform: 'gitlab', remote: path.join(tmp, 'r', 'y.git') }],
    });
    const work = path.join(tmp, 'trabajo');
    await git(tmp, 'init', '-q', '--initial-branch=main', work);
    await writeFile(path.join(work, 'a'), 'a');
    await git(work, 'add', '.');
    await git(work, 'commit', '-q', '-m', 'a');
    await git(work, 'tag', 'v1');
    const sha = (await git(work, 'rev-parse', 'HEAD')).stdout.trim();
    await git(work, 'push', '-q', path.join(tmp, 'datos', 'repos', 'demo.git'), 'main', 'v1');
    await original.app.pushChange.execute({ mirror: 'demo', branch: 'main', commit: sha });

    // Un archivo de Git LFS guardado en Minigit: no va en el bundle, se copia aparte.
    const oid = 'ab'.repeat(32);
    const lfsFile = (repo: string) => path.join(repo, 'lfs', 'objects', 'ab', 'ab', oid);
    await mkdir(path.dirname(lfsFile(path.join(tmp, 'datos', 'repos', 'demo.git'))), { recursive: true });
    await writeFile(lfsFile(path.join(tmp, 'datos', 'repos', 'demo.git')), 'archivo grande');

    const copy = backup(path.join(tmp, 'datos'), path.join(tmp, 'copias'));
    assert.deepEqual((await readdir(path.join(copy, 'repos'))).sort(), ['demo.bundle', 'demo.lfs']);

    const { repos } = await restore(copy, path.join(tmp, 'restaurados'));
    assert.equal(repos, 2);
    const restored = await start('restaurados');
    assert.equal(restored.secrets.apiToken, original.secrets.apiToken, 'conserva los tokens');
    const view = await restored.app.getMirror.execute({ name: 'demo' });
    assert.deepEqual(view.branches.map((b) => [b.branch, b.status, b.base, b.outdated]), [['main', 'in_sync', sha, false]]);
    const repo = path.join(tmp, 'restaurados', 'repos', 'demo.git');
    assert.equal((await git(repo, 'rev-parse', 'refs/tags/v1')).code, 0, 'conserva las etiquetas');
    assert.equal((await git(repo, 'remote')).stdout.trim(), '', 'la copia no queda como remoto');
    assert.ok(existsSync(path.join(tmp, 'restaurados', 'repos', 'vacio.git', 'HEAD')), 'también los vacíos');
    assert.equal(await readFile(lfsFile(repo), 'utf8'), 'archivo grande', 'y los archivos de Git LFS');

    // Tras arrancar, el repositorio restaurado tiene sus hooks y replica un push nuevo.
    await writeFile(path.join(work, 'b'), 'b');
    await git(work, 'add', '.');
    await git(work, 'commit', '-q', '-m', 'b');
    const next = (await git(work, 'rev-parse', 'HEAD')).stdout.trim();
    await git(work, 'push', '-q', repo, 'main');
    const result = await restored.app.pushChange.execute({ mirror: 'demo', branch: 'main', commit: next });
    assert.equal(result.status, 'in_sync');
    assert.equal((await git(remotes.github, 'rev-parse', 'refs/heads/main')).stdout.trim(), next);
  });

  it('sin secretos, si se pide', async () => {
    const copy = backup(path.join(tmp, 'datos'), path.join(tmp, 'copias-sin'), { secrets: false });
    assert.ok(!existsSync(path.join(copy, 'secrets')));
  });

  it('no restaura sobre datos existentes ni con Minigit en marcha', async () => {
    const copy = backup(path.join(tmp, 'datos'), path.join(tmp, 'copias-2'));
    await assert.rejects(restore(copy, path.join(tmp, 'datos')), /ya tiene espejos/);
    const busy = path.join(tmp, 'ocupada');
    // Otro Minigit (en otro equipo, con su latido al día) tiene la carpeta.
    const lock = await acquireDataLock(busy, { waitMs: 0, host: 'otro-equipo', pid: 1 });
    try {
      await assert.rejects(restore(copy, busy), /ya hay otro Minigit/);
    } finally {
      lock.release();
    }
    await assert.rejects(restore(path.join(tmp, 'no-es-copia'), path.join(tmp, 'otra')), /no es una copia/);
  });
});
