import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createMinigit } from '../../src/bootstrap.ts';
import { loadConfig } from '../../src/infrastructure/config/config.ts';
import { loadSecrets, type Secrets } from '../../src/infrastructure/config/secrets.ts';
import { runGit } from '../../src/infrastructure/out/git/run-git.ts';
import { LocalConnector } from '../support/local-connector.ts';

// Borrar ramas y etiquetas en todas partes con git real y la API.
describe('borrar ramas y etiquetas con git real', () => {
  let tmp: string;
  let server: Server;
  let base: string;
  let secrets: Secrets;
  let bare: string;
  let work: string;
  const remotes = { github: '', gitlab: '' };
  const git = (cwd: string, ...args: string[]) => runGit(args, { cwd });
  const ref = async (repo: string, name: string) => (await git(repo, 'rev-parse', '--verify', '-q', name)).stdout.trim();
  const call = async (method: string, p: string, body?: unknown) => {
    const res = await fetch(`${base}${p}`, {
      method,
      headers: { Authorization: `Bearer ${secrets.apiToken}`, 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: res.status, body: (await res.json()) as any };
  };
  const until = async (check: () => Promise<boolean>) => {
    for (let i = 0; i < 100; i++) {
      if (await check()) return;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error('no llegó a pasar');
  };
  const deleteRef = async (kind: 'branch' | 'tag', name: string) => {
    const p = await call('POST', '/api/mirrors/demo/delete-preview', { kind, name });
    assert.equal(p.status, 200, JSON.stringify(p.body));
    return call('POST', '/api/mirrors/demo/delete-ref', { kind, name, confirm: p.body.confirm });
  };

  before(async () => {
    tmp = await mkdtemp(path.join(tmpdir(), 'minigit borrar '));
    await writeFile(path.join(tmp, 'gitconfig'), '[user]\n\tname = x\n\temail = x@x\n');
    Object.assign(process.env, { GIT_CONFIG_GLOBAL: path.join(tmp, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1' });
    const probe = createServer();
    await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
    const port = (probe.address() as AddressInfo).port;
    await new Promise((resolve) => probe.close(resolve));
    base = `http://127.0.0.1:${port}`;
    const config = loadConfig({ MINIGIT_PORT: String(port), MINIGIT_DATA_DIR: 'data' }, tmp);
    secrets = await loadSecrets(config);
    ({ server } = createMinigit({
      config,
      secrets,
      gitProtocols: ['file'],
      connectors: [new LocalConnector('github', 'GitHub'), new LocalConnector('gitlab', 'GitLab')],
    }));
    await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
    for (const p of ['github', 'gitlab'] as const) {
      remotes[p] = path.join(tmp, 'r', `${p}.git`);
      await git(tmp, 'init', '-q', '--bare', '--initial-branch=main', remotes[p]);
    }
    await call('POST', '/api/mirrors', {
      name: 'demo',
      targets: [
        { platform: 'github', remote: remotes.github },
        { platform: 'gitlab', remote: remotes.gitlab },
      ],
    });
    bare = path.join(tmp, 'data', 'repos', 'demo.git');
    work = path.join(tmp, 'trabajo');
    await git(tmp, 'init', '-q', '--initial-branch=main', work);
    await writeFile(path.join(work, 'a'), 'a');
    await git(work, 'add', '.');
    await git(work, 'commit', '-q', '-m', 'a');
    await git(work, 'branch', 'tema');
    await git(work, 'tag', '-a', 'v1', '-m', 'versión 1');
    await git(work, 'push', '-q', bare, 'main', 'tema', 'v1');
    await until(async () => (await ref(remotes.gitlab, 'refs/heads/tema')) !== '');
    await call('POST', '/api/mirrors/demo/tags');
  });

  after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await rm(tmp, { recursive: true, force: true });
  });

  it('borra una rama en Minigit y en todas las plataformas', async () => {
    // Algo traído de una plataforma para esa rama: también se limpia.
    await git(bare, 'update-ref', 'refs/minigit/incoming/gitlab/tema', await ref(bare, 'refs/heads/tema'));
    const r = await deleteRef('branch', 'tema');
    assert.equal(r.status, 200);
    assert.equal(r.body.deleted, true, JSON.stringify(r.body));
    for (const repo of [bare, remotes.github, remotes.gitlab]) assert.equal(await ref(repo, 'refs/heads/tema'), '');
    assert.equal(await ref(bare, 'refs/minigit/incoming/gitlab/tema'), '');
    const view = (await call('GET', '/api/mirrors/demo')).body;
    assert.ok(!view.branches.some((b: { branch: string }) => b.branch === 'tema'));
  });

  it('borra una etiqueta anotada en todas partes', async () => {
    assert.notEqual(await ref(remotes.github, 'refs/tags/v1'), '');
    const r = await deleteRef('tag', 'v1');
    assert.equal(r.body.deleted, true, JSON.stringify(r.body));
    for (const repo of [bare, remotes.github, remotes.gitlab]) assert.equal(await ref(repo, 'refs/tags/v1'), '');
  });

  it('el push de un borrado a Minigit sigue rechazado: borrar es una acción explícita', async () => {
    await git(work, 'push', '-q', bare, 'main:otra');
    await until(async () => (await ref(remotes.gitlab, 'refs/heads/otra')) !== '');
    const r = await git(work, 'push', bare, ':otra');
    assert.notEqual(r.code, 0);
    assert.notEqual(await ref(bare, 'refs/heads/otra'), '');
  });

  it('no borra si una plataforma cambió desde la vista previa', async () => {
    const p = await call('POST', '/api/mirrors/demo/delete-preview', { kind: 'branch', name: 'otra' });
    // Alguien hace push a "otra" directamente en gitlab.
    const extra = path.join(tmp, 'extra');
    await git(tmp, 'clone', '-q', remotes.gitlab, extra);
    await git(extra, 'checkout', '-q', 'otra');
    await writeFile(path.join(extra, 'b'), 'b');
    await git(extra, 'add', '.');
    await git(extra, 'commit', '-q', '-m', 'b');
    await git(extra, 'push', '-q', 'origin', 'otra');
    const r = await call('POST', '/api/mirrors/demo/delete-ref', { kind: 'branch', name: 'otra', confirm: p.body.confirm });
    assert.equal(r.status, 409);
    for (const repo of [bare, remotes.github, remotes.gitlab]) assert.notEqual(await ref(repo, 'refs/heads/otra'), '');
  });

  it('la rama por defecto no se borra; un tipo raro es 400', async () => {
    assert.equal((await call('POST', '/api/mirrors/demo/delete-preview', { kind: 'branch', name: 'main' })).status, 400);
    assert.equal((await call('POST', '/api/mirrors/demo/delete-preview', { kind: 'otro', name: 'main' })).status, 400);
    assert.equal((await call('POST', '/api/mirrors/demo/delete-ref', { kind: 'tag', name: 'nada', confirm: 'x' })).status, 404);
  });
});
