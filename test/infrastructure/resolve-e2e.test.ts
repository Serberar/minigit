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

// Resolver divergencias de punta a punta: servidor real, git real y la API HTTP.
describe('resolver divergencias con git real', () => {
  let tmp: string;
  let server: Server;
  let base: string;
  let secrets: Secrets;
  let bare: string;
  const remotes = { github: '', gitlab: '' };
  const git = (cwd: string, ...args: string[]) => runGit(args, { cwd });
  const head = async (repo: string, branch = 'main') => (await git(repo, 'rev-parse', '--verify', '-q', `refs/heads/${branch}`)).stdout.trim();
  const call = async (method: string, p: string, body?: unknown) => {
    const res = await fetch(`${base}${p}`, {
      method,
      headers: { Authorization: `Bearer ${secrets.apiToken}`, 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: res.status, body: (await res.json()) as any };
  };
  const statusOf = async (branch: string) => (await call('GET', '/api/mirrors/demo')).body.branches.find((b: { branch: string }) => b.branch === branch);
  const until = async (check: () => Promise<boolean>) => {
    for (let i = 0; i < 100; i++) {
      if (await check()) return;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error('no llegó a pasar');
  };
  let n = 0;
  // Commit nuevo sobre `from` en un repositorio, sin pasar por sus hooks (cambio hecho en la plataforma).
  const commitInto = async (repo: string, branch: string, from: string, message: string) => {
    const work = path.join(tmp, `w${n++}`);
    await git(tmp, 'clone', '-q', repo, work);
    await git(work, 'checkout', '-q', '-B', branch, from);
    await writeFile(path.join(work, `f${n}`), message);
    await git(work, 'add', '.');
    await git(work, 'commit', '-q', '-m', message);
    await git(repo, 'fetch', '-q', work, `+refs/heads/${branch}:refs/heads/${branch}`);
    return (await git(work, 'rev-parse', 'HEAD')).stdout.trim();
  };
  // Push a Minigit por el hook, como haría el usuario.
  const pushToMinigit = async (branch: string, from: string, message: string) => {
    const work = path.join(tmp, `w${n++}`);
    await git(tmp, 'clone', '-q', bare, work);
    await git(work, 'checkout', '-q', '-B', branch, from);
    await writeFile(path.join(work, `f${n}`), message);
    await git(work, 'add', '.');
    await git(work, 'commit', '-q', '-m', message);
    await git(work, 'push', '-q', 'origin', `HEAD:refs/heads/${branch}`);
    return { work, sha: (await git(work, 'rev-parse', 'HEAD')).stdout.trim() };
  };
  // Rama en divergencia: Minigit y github en "nuestro", gitlab en "suyo"; los dos sobre el mismo inicio.
  const diverge = async (branch: string) => {
    const start = await commitInto(bare, branch, 'main', `inicio ${branch}`);
    await call('POST', '/api/mirrors/demo/push', { branch, commit: start });
    const theirs = await commitInto(remotes.gitlab, branch, start, `suyo ${branch}`);
    const ours = await pushToMinigit(branch, start, `nuestro ${branch}`);
    await until(async () => (await statusOf(branch))?.status === 'diverged');
    return { start, theirs, ours: ours.sha, work: ours.work };
  };

  before(async () => {
    tmp = await mkdtemp(path.join(tmpdir(), 'minigit resolver '));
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
    const work = path.join(tmp, 'inicio');
    await git(tmp, 'init', '-q', '--initial-branch=main', work);
    await writeFile(path.join(work, 'a'), 'a');
    await git(work, 'add', '.');
    await git(work, 'commit', '-q', '-m', 'a');
    await git(work, 'push', '-q', bare, 'main');
    await until(async () => (await head(remotes.gitlab)) !== '');
  });

  after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await rm(tmp, { recursive: true, force: true });
  });

  it('la vista previa lista los commits que se perderían con sus mensajes', async () => {
    const d = await diverge('uno');
    const { status, body } = await call('POST', '/api/mirrors/demo/resolution', { branch: 'uno' });
    assert.equal(status, 200);
    const [mine, theirs] = body.options;
    assert.equal(mine.keep, 'minigit');
    assert.deepEqual(mine.losses.map((l: any) => [l.where, l.total, l.commits[0].subject]), [['gitlab', 1, 'suyo uno']]);
    assert.equal(theirs.keep, 'gitlab');
    assert.equal(theirs.commit, d.theirs);
    assert.deepEqual(theirs.losses.map((l: any) => [l.where, l.commits[0].sha]), [['minigit', d.ours], ['github', d.ours]]);
    assert.equal(await head(remotes.gitlab, 'uno'), d.theirs, 'nada cambia');
  });

  it('con una confirmación que ya no vale, no toca nada', async () => {
    const { body } = await call('POST', '/api/mirrors/demo/resolution', { branch: 'uno' });
    const moved = await commitInto(remotes.gitlab, 'uno', await head(remotes.gitlab, 'uno'), 'otro más');
    const r = await call('POST', '/api/mirrors/demo/resolve', { branch: 'uno', keep: 'minigit', confirm: body.confirm });
    assert.equal(r.status, 409);
    assert.equal(await head(remotes.gitlab, 'uno'), moved);
  });

  it('quedarse con la versión de una plataforma: Minigit y las demás pasan a tenerla', async () => {
    const theirs = await head(remotes.gitlab, 'uno');
    const { body } = await call('POST', '/api/mirrors/demo/resolution', { branch: 'uno' });
    const r = await call('POST', '/api/mirrors/demo/resolve', { branch: 'uno', keep: 'gitlab', confirm: body.confirm });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.status, 'in_sync');
    assert.equal(await head(bare, 'uno'), theirs);
    assert.equal(await head(remotes.github, 'uno'), theirs);
    const b = await statusOf('uno');
    assert.equal(b.status, 'in_sync');
    assert.equal(b.history[0].kind, 'resolution');
  });

  it('quedarse con la versión de Minigit sustituye la rama de la plataforma', async () => {
    const d = await diverge('dos');
    const { body } = await call('POST', '/api/mirrors/demo/resolution', { branch: 'dos' });
    const r = await call('POST', '/api/mirrors/demo/resolve', { branch: 'dos', keep: 'minigit', confirm: body.confirm });
    assert.equal(r.body.status, 'in_sync');
    assert.equal(await head(remotes.gitlab, 'dos'), d.ours);
    assert.equal(await head(remotes.github, 'dos'), d.ours);
    assert.equal(await head(bare, 'dos'), d.ours);
  });

  it('tras resolver, los push siguientes se replican con normalidad', async () => {
    const { sha } = await pushToMinigit('dos', await head(bare, 'dos'), 'después');
    await until(async () => (await head(remotes.gitlab, 'dos')) === sha);
    assert.equal((await statusOf('dos')).status, 'in_sync');
  });

  it('sin divergencia, la API responde 409; sin campos, 400', async () => {
    assert.equal((await call('POST', '/api/mirrors/demo/resolution', { branch: 'main' })).status, 409);
    assert.equal((await call('POST', '/api/mirrors/demo/resolve', { branch: 'main' })).status, 400);
    assert.equal((await call('POST', '/api/mirrors/demo/resolve', { branch: 'main', keep: 'minigit', confirm: 'x' })).status, 409);
  });
});
