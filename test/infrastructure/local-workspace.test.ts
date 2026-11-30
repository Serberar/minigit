import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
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

  it('clonar y conectar con git de verdad; un push desde el clon llega a Minigit y a las plataformas', async () => {
    // El hook avisa al puerto de la configuración: se busca uno libre antes de arrancar.
    const probe = createServer();
    await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
    const port = (probe.address() as AddressInfo).port;
    await new Promise((resolve) => probe.close(resolve));
    const config = loadConfig({ MINIGIT_PORT: String(port), MINIGIT_DATA_DIR: 'datos-local', MINIGIT_LOCAL_ROOTS: 'disco' }, tmp);
    const secrets = await loadSecrets(config);
    const { server, close } = createMinigit({ config, secrets, gitProtocols: ['file'], connectors: [new LocalConnector('uno', 'Uno'), new LocalConnector('dos', 'Dos')] });
    await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
    try {
      const base = `http://127.0.0.1:${port}`;
      const call = async (method: string, p: string, body?: unknown) => {
        const res = await fetch(`${base}${p}`, { method, headers: { Authorization: `Bearer ${secrets.apiToken}`, 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
        return { status: res.status, body: (await res.json()) as any };
      };
      const platforms = ['uno', 'dos'].map((p) => path.join(tmp, 'plataformas', `${p}.git`));
      for (const p of platforms) await git(tmp, 'init', '-q', '--bare', '--initial-branch=main', p);
      assert.equal((await call('POST', '/api/mirrors', { name: 'demo', targets: [{ platform: 'uno', remote: platforms[0] }, { platform: 'dos', remote: platforms[1] }] })).status, 201);

      // Clonar el espejo (vacío) en una carpeta.
      const parent = path.join(tmp, 'casa');
      mkdirSync(parent);
      const cloned = await call('POST', '/api/local/clone', { mirror: 'demo', parent, folder: 'mi-demo' });
      assert.equal(cloned.status, 201, JSON.stringify(cloned.body));
      assert.equal(cloned.body.mirror, 'demo');
      const dir = path.join(parent, 'mi-demo');
      assert.equal((await call('POST', '/api/local/clone', { mirror: 'demo', parent, folder: 'mi-demo' })).status, 409, 'ya existe');
      assert.equal((await call('POST', '/api/local/clone', { mirror: 'demo', parent: 'relativa', folder: 'x' })).status, 409);

      // Conectar un clon que iba directo a una plataforma: origin pasa a ser Minigit.
      const other = await repo('otro-clon', { origin: platforms[0]! });
      await call('POST', '/api/local/scan');
      for (let i = 0; i < 50 && (await call('GET', '/api/local/projects')).body.status === 'scanning'; i++) await new Promise((r) => setTimeout(r, 100));
      const connected = await call('POST', '/api/local/connect', { path: other, mirror: 'demo', mode: 'origin' });
      assert.equal(connected.status, 200, JSON.stringify(connected.body));
      assert.deepEqual(connected.body.remotes.map((r: any) => [r.name, r.mirror]).sort(), [['origin', 'demo'], ['plataforma', null]]);
      assert.equal((await git(other, 'remote', 'get-url', 'plataforma')).stdout.trim(), platforms[0]);

      // Un commit desde el clon, push a origin (Minigit): llega a las dos plataformas.
      await writeFile(path.join(dir, 'a.txt'), 'hola');
      await git(dir, 'add', '.');
      await git(dir, 'commit', '-q', '-m', 'primero');
      const push = await git(dir, 'push', '-q', 'origin', 'HEAD:main');
      assert.equal(push.code, 0, push.stderr);
      const head = (await git(dir, 'rev-parse', 'HEAD')).stdout.trim();
      for (let i = 0; i < 50 && (await git(platforms[1]!, 'rev-parse', '--verify', '-q', 'refs/heads/main')).stdout.trim() !== head; i++) await new Promise((r) => setTimeout(r, 100));
      for (const p of platforms) assert.equal((await git(p, 'rev-parse', 'refs/heads/main')).stdout.trim(), head);
    } finally {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      close();
    }
  });
});
