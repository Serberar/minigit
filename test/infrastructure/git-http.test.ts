import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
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

// Push y clone por HTTP contra un Minigit real: lo que se usa en Render (allí, por HTTPS).
describe('git por HTTP', () => {
  let tmp: string;
  let server: Server;
  let base: string;
  let secrets: Secrets;
  let env: NodeJS.ProcessEnv;
  let work: string;
  const remotes = { github: '', gitlab: '' };

  const git = (cwd: string, ...args: string[]) => runGit(args, { cwd, env });
  const withToken = (password: string) => `${base.replace('http://', `http://minigit:${password}@`)}/git/demo.git`;

  before(async () => {
    tmp = await mkdtemp(path.join(tmpdir(), 'minigit git-http '));
    const gitconfig = path.join(tmp, 'gitconfig');
    await writeFile(gitconfig, '[user]\n\tname = x\n\temail = x@x\n');
    Object.assign(process.env, { GIT_CONFIG_GLOBAL: gitconfig, GIT_CONFIG_NOSYSTEM: '1' });
    env = { GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: '' };

    const probe = createServer();
    await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
    const port = (probe.address() as AddressInfo).port;
    await new Promise((resolve) => probe.close(resolve));
    base = `http://127.0.0.1:${port}`;

    const config = loadConfig({ MINIGIT_PORT: String(port), MINIGIT_DATA_DIR: 'data', MINIGIT_PUBLIC_URL: base, MINIGIT_MAX_PUSH_MB: '1' }, tmp);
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
    const created = await fetch(`${base}/api/mirrors`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${secrets.apiToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'demo', targets: [{ platform: 'github', remote: remotes.github }, { platform: 'gitlab', remote: remotes.gitlab }] }),
    });
    assert.equal(((await created.json()) as { pushUrl: string }).pushUrl, `${base}/git/demo.git`, 'la dirección para hacer push es la pública');

    work = path.join(tmp, 'trabajo');
    await git(tmp, 'init', '-q', '--initial-branch=main', work);
    await writeFile(path.join(work, 'a.txt'), 'a');
    await git(work, 'add', '.');
    await git(work, 'commit', '-q', '-m', 'a');
  });

  after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await rm(tmp, { recursive: true, force: true });
  });

  it('sin credenciales pide usuario y contraseña, y no deja hacer push', async () => {
    const res = await fetch(`${base}/git/demo.git/info/refs?service=git-receive-pack`);
    assert.equal(res.status, 401);
    assert.match(res.headers.get('www-authenticate') ?? '', /^Basic realm="Minigit"/);
    const push = await git(work, 'push', `${base}/git/demo.git`, 'main');
    assert.notEqual(push.code, 0);
  });

  it('con una contraseña incorrecta no deja hacer push', async () => {
    const push = await git(work, 'push', withToken('incorrecta'), 'main');
    assert.notEqual(push.code, 0);
    assert.match(push.stderr, /401|Authentication failed|could not read/i);
  });

  it('con el token, el push llega a Minigit y se replica en todas las plataformas', async () => {
    const push = await git(work, 'push', withToken(secrets.apiToken), 'main');
    assert.equal(push.code, 0, push.stderr);
    assert.match(push.stderr, /Minigit: main -> [0-9a-f]{7}/);
    assert.match(push.stderr, /Sincronizado en todas las plataformas/);
    const sha = (await git(work, 'rev-parse', 'HEAD')).stdout.trim();
    for (const p of ['github', 'gitlab'] as const) {
      assert.equal((await git(remotes[p], 'rev-parse', 'refs/heads/main')).stdout.trim(), sha, p);
    }
  });

  it('se puede clonar por HTTP con el token', async () => {
    const clone = path.join(tmp, 'clon');
    const result = await git(tmp, 'clone', '-q', withToken(secrets.apiToken), clone);
    assert.equal(result.code, 0, result.stderr);
    assert.equal((await git(clone, 'rev-parse', 'HEAD')).stdout.trim(), (await git(work, 'rev-parse', 'HEAD')).stdout.trim());
  });

  it('solo expone el protocolo de git: nada de archivos del repositorio ni rutas fuera de él', async () => {
    const auth = { Authorization: `Bearer ${secrets.apiToken}` };
    for (const p of ['/git/demo.git/config', '/git/demo.git/hooks/post-receive', '/git/demo.git/objects/info/packs', '/git/../data/secrets/api-token', '/git/%2e%2e/secrets.git/info/refs', '/git/DEMO.git/info/refs', '/git/no-existe.git/info/refs']) {
      const res = await fetch(`${base}${p}`, { headers: auth });
      assert.equal(res.status, 404, p);
    }
  });

  it('corta un push que supera el tamaño máximo', async () => {
    await writeFile(path.join(work, 'grande.bin'), randomBytes(3 * 1024 * 1024));
    await git(work, 'add', '.');
    await git(work, 'commit', '-q', '-m', 'grande');
    const push = await git(work, 'push', withToken(secrets.apiToken), 'main');
    assert.notEqual(push.code, 0);
    await git(work, 'reset', '-q', '--hard', 'HEAD~1');
  });

  it('con el repositorio ocupado (por ejemplo, migrando) también rechaza el push por HTTP', async () => {
    const busy = path.join(tmp, 'data', 'repos', 'demo.git', 'minigit-busy');
    await writeFile(busy, 'migración en curso\n');
    await writeFile(path.join(work, 'b.txt'), 'b');
    await git(work, 'add', '.');
    await git(work, 'commit', '-q', '-m', 'b');
    const push = await git(work, 'push', withToken(secrets.apiToken), 'main');
    await rm(busy);
    assert.notEqual(push.code, 0);
    assert.match(push.stderr, /Minigit: migración en curso/);
  });
});
