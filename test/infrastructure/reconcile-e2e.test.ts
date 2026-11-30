import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { Minigit } from '../../src/application/ports/in/minigit.ts';
import { createMinigit } from '../../src/bootstrap.ts';
import { loadConfig } from '../../src/infrastructure/config/config.ts';
import { loadSecrets } from '../../src/infrastructure/config/secrets.ts';
import { runGit } from '../../src/infrastructure/out/git/run-git.ts';
import { LocalConnector } from '../support/local-connector.ts';

// Puesta al día con git real y sin servidor escuchando: ni los hooks de Minigit ni los webhooks llegan,
// y aun así la puesta al día periódica deja todo sincronizado.
describe('puesta al día periódica con git real', () => {
  let tmp: string;
  let app: Minigit;
  let close: () => void;
  let bare: string;
  const remotes = { github: '', gitlab: '' };
  const git = (cwd: string, ...args: string[]) => runGit(args, { cwd });
  const head = async (repo: string, ref = 'refs/heads/main') => (await git(repo, 'rev-parse', '--verify', '-q', ref)).stdout.trim();
  // Un commit nuevo en un repositorio, sin pasar por los hooks del destino.
  const commitInto = async (repo: string, file: string, branch = 'main') => {
    const work = path.join(tmp, `w-${file}`);
    await git(tmp, 'clone', '-q', repo, work);
    await git(work, 'checkout', '-q', '-B', branch);
    await writeFile(path.join(work, file), file);
    await git(work, 'add', '.');
    await git(work, 'commit', '-q', '-m', file);
    const sha = (await git(work, 'rev-parse', 'HEAD')).stdout.trim();
    // fetch desde el repositorio destino: no ejecuta sus hooks de recepción.
    await git(repo, 'fetch', '-q', work, `+refs/heads/${branch}:refs/heads/${branch}`);
    return sha;
  };

  before(async () => {
    tmp = await mkdtemp(path.join(tmpdir(), 'minigit reconcile '));
    await writeFile(path.join(tmp, 'gitconfig'), '[user]\n\tname = x\n\temail = x@x\n');
    Object.assign(process.env, { GIT_CONFIG_GLOBAL: path.join(tmp, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1' });
    const config = loadConfig({ MINIGIT_PORT: '9', MINIGIT_DATA_DIR: 'data' }, tmp);
    const secrets = await loadSecrets(config);
    ({ app, close } = createMinigit({
      config,
      secrets,
      gitProtocols: ['file'],
      connectors: [new LocalConnector('github', 'GitHub'), new LocalConnector('gitlab', 'GitLab')],
    }));
    for (const p of ['github', 'gitlab'] as const) {
      remotes[p] = path.join(tmp, 'r', `${p}.git`);
      await git(tmp, 'init', '-q', '--bare', '--initial-branch=main', remotes[p]);
    }
    await app.registerMirror.execute({
      name: 'demo',
      targets: [
        { platform: 'github', remote: remotes.github },
        { platform: 'gitlab', remote: remotes.gitlab },
      ],
    });
    bare = path.join(tmp, 'data', 'repos', 'demo.git');
  });

  after(async () => {
    close();
    await rm(tmp, { recursive: true, force: true });
  });

  it('replica lo que llegó a Minigit sin avisar', async () => {
    const sha = await commitInto(bare, 'a');
    const r = await app.reconcile.execute({ pollPlatforms: false });
    assert.deepEqual(r.errors, []);
    assert.equal(r.synced, 1);
    assert.equal(await head(remotes.github), sha);
    assert.equal(await head(remotes.gitlab), sha);
  });

  it('trae un cambio hecho en una plataforma sin webhook y lo replica en las demás', async () => {
    const sha = await commitInto(remotes.gitlab, 'b');
    const r = await app.reconcile.execute({ pollPlatforms: true });
    assert.deepEqual(r.errors, []);
    assert.equal(r.pulled, 1);
    assert.equal(await head(bare), sha);
    assert.equal(await head(remotes.github), sha);
    const view = await app.getMirror.execute({ name: 'demo' });
    assert.equal(view.branches.find((b) => b.branch === 'main')?.status, 'in_sync');
  });

  it('una rama nueva creada en una plataforma llega a Minigit y a las demás', async () => {
    const sha = await commitInto(remotes.github, 'c', 'tema');
    const r = await app.reconcile.execute({ pollPlatforms: true });
    assert.equal(r.pulled, 1);
    assert.equal(await head(bare, 'refs/heads/tema'), sha);
    assert.equal(await head(remotes.gitlab, 'refs/heads/tema'), sha);
  });

  it('todo sincronizado: otra vuelta no hace nada', async () => {
    const r = await app.reconcile.execute({ pollPlatforms: true });
    assert.deepEqual(r, { retried: 0, synced: 0, pulled: 0, errors: [] });
  });

  it('un remoto que no responde se informa y no bloquea', async () => {
    await rm(remotes.github, { recursive: true, force: true });
    const r = await app.reconcile.execute({ pollPlatforms: true });
    assert.ok(r.errors.some((e) => e.includes('github')), r.errors.join('\n'));
    await git(tmp, 'init', '-q', '--bare', '--initial-branch=main', remotes.github);
  });
});
