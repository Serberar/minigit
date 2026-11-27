import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createMinigit } from '../../src/bootstrap.ts';
import { loadConfig } from '../../src/infrastructure/config/config.ts';
import { loadSecrets, type Secrets } from '../../src/infrastructure/config/secrets.ts';
import { runGit } from '../../src/infrastructure/out/git/run-git.ts';
import { LocalConnector } from '../support/local-connector.ts';

// Editar, renombrar y borrar un espejo con git real.
describe('gestión de espejos con git real', () => {
  let tmp: string;
  let server: Server;
  let base: string;
  let secrets: Secrets;
  let work: string;
  const remotes: Record<string, string> = {};
  const git = (cwd: string, ...args: string[]) => runGit(args, { cwd });
  const head = async (repo: string) => (await git(repo, 'rev-parse', '--verify', '-q', 'refs/heads/main')).stdout.trim();
  const call = async (method: string, route: string, body?: unknown) => {
    const res = await fetch(`${base}${route}`, {
      method,
      headers: { Authorization: `Bearer ${secrets.apiToken}`, 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: res.status, data: (await res.json()) as any };
  };
  const targets = (...names: string[]) => names.map((p) => ({ platform: p, remote: remotes[p] }));

  before(async () => {
    tmp = await mkdtemp(path.join(tmpdir(), 'minigit gestion '));
    await writeFile(path.join(tmp, 'gitconfig'), '[user]\n\tname = x\n\temail = x@x\n');
    Object.assign(process.env, { GIT_CONFIG_GLOBAL: path.join(tmp, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1' });
    const config = loadConfig({ MINIGIT_PORT: '4000', MINIGIT_DATA_DIR: 'data' }, tmp);
    secrets = await loadSecrets(config);
    ({ server } = createMinigit({
      config,
      secrets,
      gitProtocols: ['file'],
      connectors: ['uno', 'dos', 'tres'].map((p) => new LocalConnector(p, p.toUpperCase())),
    }));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    for (const p of ['uno', 'dos', 'tres']) {
      remotes[p] = path.join(tmp, 'r', `${p}.git`);
      await git(tmp, 'init', '-q', '--bare', '--initial-branch=main', remotes[p]!);
    }
    assert.equal((await call('POST', '/api/mirrors', { name: 'demo', targets: targets('uno', 'dos') })).status, 201);
    work = path.join(tmp, 'trabajo');
    await git(tmp, 'init', '-q', '--initial-branch=main', work);
    await writeFile(path.join(work, 'a'), 'a');
    await git(work, 'add', '.');
    await git(work, 'commit', '-q', '-m', 'a');
    // El hook avisa al servidor de la configuración (puerto 4000, que no es este): se replica a mano.
    await git(work, 'push', '-q', path.join(tmp, 'data', 'repos', 'demo.git'), 'main');
    await call('POST', '/api/mirrors/demo/sync');
  });

  after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await rm(tmp, { recursive: true, force: true });
  });

  it('añadir una plataforma le envía las ramas', async () => {
    const sha = await head(work);
    assert.equal(await head(remotes['tres']!), '');
    const r = await call('PUT', '/api/mirrors/demo', { targets: targets('uno', 'dos', 'tres') });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(await head(remotes['tres']!), sha);
    assert.equal(r.data.mirror.branches[0].status, 'in_sync');
  });

  it('renombrar: el repositorio y el estado pasan al nombre nuevo, y un push allí se replica', async () => {
    const r = await call('POST', '/api/mirrors/demo/rename', { name: 'renombrado' });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.ok(!existsSync(path.join(tmp, 'data', 'repos', 'demo.git')));
    assert.equal((await call('GET', '/api/mirrors/demo')).status, 404);
    const view = (await call('GET', '/api/mirrors/renombrado')).data;
    assert.equal(view.branches[0].status, 'in_sync');

    await writeFile(path.join(work, 'b'), 'b');
    await git(work, 'add', '.');
    await git(work, 'commit', '-q', '-m', 'b');
    const push = await git(work, 'push', path.join(tmp, 'data', 'repos', 'renombrado.git'), 'main');
    assert.equal(push.code, 0, push.stderr);
    await call('POST', '/api/mirrors/renombrado/sync');
    assert.equal(await head(remotes['dos']!), await head(work));
  });

  it('borrar exige confirmación, quita el repositorio local y deja las plataformas intactas', async () => {
    const sha = await head(work);
    assert.equal((await call('DELETE', '/api/mirrors/renombrado', { confirm: 'no' })).status, 400);
    const r = await call('DELETE', '/api/mirrors/renombrado', { confirm: 'renombrado' });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.ok(!existsSync(path.join(tmp, 'data', 'repos', 'renombrado.git')));
    assert.deepEqual((await call('GET', '/api/mirrors')).data, []);
    for (const p of ['uno', 'dos', 'tres']) assert.equal(await head(remotes[p]!), sha, `${p} conserva todo`);
  });
});
