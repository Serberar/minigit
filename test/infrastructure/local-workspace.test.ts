import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createMinigit } from '../../src/bootstrap.ts';
import { loadConfig } from '../../src/infrastructure/config/config.ts';
import { loadSecrets } from '../../src/infrastructure/config/secrets.ts';
import { GitLocalWorkspace } from '../../src/infrastructure/out/git/local-workspace.ts';
import { runGit } from '../../src/infrastructure/out/git/run-git.ts';
import { LocalConnector } from '../support/local-connector.ts';

// Búsqueda de proyectos en carpetas de verdad.
describe('proyectos de este equipo en el disco', () => {
  let tmp: string;
  const git = (cwd: string, ...a: string[]) => runGit(a, { cwd });
  const repo = async (rel: string, remotes: Record<string, string> = {}) => {
    const dir = path.join(tmp, 'disco', rel);
    mkdirSync(dir, { recursive: true });
    await git(dir, 'init', '-q', '--initial-branch=trabajo');
    for (const [name, url] of Object.entries(remotes)) await git(dir, 'remote', 'add', name, url);
    return dir;
  };

  before(async () => {
    tmp = await mkdtemp(path.join(tmpdir(), 'minigit equipo '));
    await writeFile(path.join(tmp, 'gitconfig'), '[user]\n\tname = Ana\n\temail = ana@example.invalid\n');
    Object.assign(process.env, { GIT_CONFIG_GLOBAL: path.join(tmp, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1' });
    await repo('proyectos/web', { origin: 'https://github.com/ana/web.git', minigit: 'C:/datos/repos/web.git' });
    await repo('proyectos/web/sub-repo-dentro');
    await repo('proyectos/app/node_modules/paquete');
    await repo('.oculta/repo');
    await repo('a/b/c/d/profundo');
    await writeFile(path.join(tmp, 'disco', 'archivo.txt'), 'no es carpeta');
  });

  after(() => rm(tmp, { recursive: true, force: true }));

  it('encuentra los repositorios sin entrar en uno ya encontrado, ni en node_modules, ocultas o demasiado hondo', async () => {
    const ws = new GitLocalWorkspace();
    const progress: number[] = [];
    const found = await ws.scan([path.join(tmp, 'disco')], 4, (p) => progress.push(p.found));
    assert.deepEqual(found.map((d) => path.relative(path.join(tmp, 'disco'), d).split(path.sep).join('/')), ['proyectos/web']);
    const deeper = await ws.scan([path.join(tmp, 'disco')], 9);
    assert.ok(deeper.some((d) => d.endsWith('profundo')), 'con más profundidad sí');
    assert.ok(progress.length >= 1);
  });

  it('lee remotos, rama e identidad de un proyecto', async () => {
    const p = await new GitLocalWorkspace().inspect(path.join(tmp, 'disco', 'proyectos', 'web'));
    assert.deepEqual(p?.remotes.map((r) => [r.name, r.url]).sort(), [['minigit', 'C:/datos/repos/web.git'], ['origin', 'https://github.com/ana/web.git']]);
    assert.equal(p?.branch, 'trabajo');
    assert.equal(p?.userEmail, 'ana@example.invalid');
  });

  it('con Minigit fuera de este equipo, las rutas de "Este equipo" no existen', async () => {
    const config = loadConfig({ MINIGIT_HOST: '0.0.0.0', MINIGIT_API_TOKEN: 'x'.repeat(40), MINIGIT_DATA_DIR: 'datos-remoto' }, tmp);
    const secrets = await loadSecrets(config);
    const { server, close } = createMinigit({ config, secrets, connectors: [new LocalConnector('uno', 'Uno'), new LocalConnector('dos', 'Dos')] });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const headers = { Authorization: `Bearer ${secrets.apiToken}` };
    assert.equal((await fetch(`${base}/api/local/projects`, { headers })).status, 404);
    assert.equal((await fetch(`${base}/api/local/scan`, { method: 'POST', headers })).status, 404);
    assert.equal(((await (await fetch(`${base}/api/info`, { headers })).json()) as { local: boolean }).local, false);
    await new Promise((resolve) => server.close(resolve));
    close();
  });
});
