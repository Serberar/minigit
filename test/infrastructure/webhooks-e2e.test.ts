import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer, request, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createMinigit } from '../../src/bootstrap.ts';
import { loadConfig } from '../../src/infrastructure/config/config.ts';
import { loadSecrets, type Secrets } from '../../src/infrastructure/config/secrets.ts';
import { runGit } from '../../src/infrastructure/out/git/run-git.ts';
import { LocalConnector, signedWebhook } from '../support/local-connector.ts';

// Sincronización en los dos sentidos con git real: un push hecho directamente en una plataforma llega a
// Minigit (por su webhook) y de ahí a las demás.
describe('cambios hechos en una plataforma (webhooks)', () => {
  let tmp: string;
  let server: Server;
  let base: string;
  let secrets: Secrets;
  const remotes = { github: '', gitlab: '' };
  const hookSecrets: Record<string, string> = {};
  const git = (cwd: string, ...args: string[]) => runGit(args, { cwd });
  const head = async (repo: string, ref = 'refs/heads/main') => (await git(repo, 'rev-parse', '--verify', '-q', ref)).stdout.trim();
  const api = async (p: string) => (await fetch(`${base}${p}`, { headers: { Authorization: `Bearer ${secrets.apiToken}` } })).json() as Promise<any>;
  const notify = (platform: 'github' | 'gitlab', payload: unknown, secret = hookSecrets[platform]!) => {
    const { headers, body } = signedWebhook(secret, payload);
    return fetch(`${base}/webhooks/demo/${platform}`, { method: 'POST', headers, body });
  };
  const until = async (check: () => Promise<boolean>) => {
    for (let i = 0; i < 100; i++) {
      if (await check()) return;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error('no llegó a pasar');
  };
  const commitIn = async (repo: string, file: string, from?: string) => {
    const work = path.join(tmp, `w-${file}`);
    await git(tmp, 'clone', '-q', repo, work);
    if (from) await git(work, 'reset', '-q', '--hard', from);
    await writeFile(path.join(work, file), file);
    await git(work, 'add', '.');
    await git(work, 'commit', '-q', '-m', file);
    await git(work, 'push', '-q', '--force', 'origin', 'HEAD:main');
    return (await git(work, 'rev-parse', 'HEAD')).stdout.trim();
  };

  before(async () => {
    tmp = await mkdtemp(path.join(tmpdir(), 'minigit webhooks '));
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
    await fetch(`${base}/api/mirrors`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${secrets.apiToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'demo', targets: [{ platform: 'github', remote: remotes.github }, { platform: 'gitlab', remote: remotes.gitlab }] }),
    });
    for (const hook of await api('/api/mirrors/demo/webhooks')) hookSecrets[hook.platform] = hook.secret;

    // Punto de partida: un commit replicado desde Minigit.
    const work = path.join(tmp, 'inicio');
    await git(tmp, 'init', '-q', '--initial-branch=main', work);
    await writeFile(path.join(work, 'a'), 'a');
    await git(work, 'add', '.');
    await git(work, 'commit', '-q', '-m', 'a');
    await git(work, 'push', '-q', path.join(tmp, 'data', 'repos', 'demo.git'), 'main');
    await until(async () => (await head(remotes.gitlab)) !== '');
  });

  after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await rm(tmp, { recursive: true, force: true });
  });

  it('da la dirección y un secreto distinto para cada plataforma', async () => {
    const hooks = await api('/api/mirrors/demo/webhooks');
    assert.deepEqual(hooks.map((h: { url: string }) => h.url), [`${base}/webhooks/demo/github`, `${base}/webhooks/demo/gitlab`]);
    assert.notEqual(hookSecrets['github'], hookSecrets['gitlab']);
    assert.ok((hookSecrets['github'] ?? '').length >= 32);
  });

  it('un push directo a una plataforma llega a Minigit y a las demás', async () => {
    const sha = await commitIn(remotes.github, 'b');
    const res = await notify('github', { ref: 'refs/heads/main', after: sha });
    assert.equal(res.status, 202);
    await until(async () => (await head(remotes.gitlab)) === sha);
    assert.equal(await head(path.join(tmp, 'data', 'repos', 'demo.git')), sha);
    const view = await api('/api/mirrors/demo');
    assert.equal(view.branches[0].status, 'in_sync');
    assert.equal(view.branches[0].base, sha);
  });

  it('el aviso de vuelta de la otra plataforma no provoca más trabajo', async () => {
    const sha = await head(remotes.gitlab);
    const res = await notify('gitlab', { ref: 'refs/heads/main', after: sha });
    assert.equal(res.status, 200);
    assert.equal(((await res.json()) as { status: string }).status, 'ignored');
  });

  it('una plataforma con otra historia queda en divergencia y no se sobrescribe nada', async () => {
    const before = await head(remotes.github);
    const parent = (await git(remotes.github, 'rev-parse', 'refs/heads/main~1')).stdout.trim();
    const theirs = await commitIn(remotes.gitlab, 'distinto', parent);
    await notify('gitlab', { ref: 'refs/heads/main', after: theirs });
    await until(async () => (await api('/api/mirrors/demo')).branches[0].status === 'diverged');
    assert.equal(await head(remotes.gitlab), theirs, 'la plataforma conserva su historia');
    assert.equal(await head(remotes.github), before);
    assert.equal(await head(path.join(tmp, 'data', 'repos', 'demo.git')), before, 'Minigit no la adopta');
  });

  it('las ramas traídas de las plataformas no se ven al clonar Minigit', async () => {
    const refs = await git(tmp, 'ls-remote', path.join(tmp, 'data', 'repos', 'demo.git'));
    assert.doesNotMatch(refs.stdout, /refs\/minigit/);
  });

  it('rechaza avisos con firma falsa, y una prueba de la plataforma se acepta sin hacer nada', async () => {
    assert.equal((await notify('github', { ref: 'refs/heads/main', after: 'f'.repeat(40) }, 'secreto-falso')).status, 401);
    const { headers, body } = signedWebhook(hookSecrets['github']!, { zen: 'hola' }, 'ping');
    const ping = await fetch(`${base}/webhooks/demo/github`, { method: 'POST', headers, body });
    assert.equal(ping.status, 200);
    assert.equal((await fetch(`${base}/webhooks/demo/github`)).status, 405);
    assert.equal((await fetch(`${base}/webhooks/nada/github`, { method: 'POST', headers, body })).status, 404);
  });

  it('muchas firmas falsas no bloquean los avisos legítimos (las plataformas comparten direcciones)', async () => {
    for (let i = 0; i < 15; i++) {
      assert.equal((await notify('github', { ref: 'refs/heads/main', after: 'f'.repeat(40) }, `falso-${i}`)).status, 401);
    }
    const { headers, body } = signedWebhook(hookSecrets['github']!, { zen: 'hola' }, 'ping');
    assert.equal((await fetch(`${base}/webhooks/demo/github`, { method: 'POST', headers, body })).status, 200);
    // Un aviso que anuncia 27 MB se rechaza sin leerlo. Solo se mandan las cabeceras: el servidor responde
    // antes de recibir el cuerpo, y enviarlo entero haría que la respuesta compitiera con el corte de conexión.
    const status = await new Promise<number>((resolve, reject) => {
      const req = request(`${base}/webhooks/demo/github`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': String(27 * 1024 * 1024) } }, (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      });
      req.on('error', reject);
      req.flushHeaders();
    });
    assert.equal(status, 413);
  });
});
