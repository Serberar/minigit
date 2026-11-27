import assert from 'node:assert/strict';
import { mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { createServer, request, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createMinigit } from '../../src/bootstrap.ts';
import { loadConfig } from '../../src/infrastructure/config/config.ts';
import { loadSecrets, type Secrets } from '../../src/infrastructure/config/secrets.ts';
import { runGit } from '../../src/infrastructure/out/git/run-git.ts';
import { LocalConnector } from '../support/local-connector.ts';

// Prueba completa con git real. Los "servidores" de cada plataforma son repositorios bare locales,
// con conectores de prueba que aceptan rutas locales (los de producción no las aceptan).

const PLATFORMS = ['github', 'gitlab', 'forgejo'] as const;
type Remotes = Record<(typeof PLATFORMS)[number], string>;

let tmp: string;
let server: Server;
let baseUrl: string;
let env: NodeJS.ProcessEnv;
let secrets: Secrets;
let port: number;

async function git(cwd: string, ...args: string[]): Promise<string> {
  const r = await runGit(args, { cwd, env });
  assert.equal(r.code, 0, `git ${args.join(' ')} falló:\n${r.stderr}`);
  return r.stdout.trim() + r.stderr.trim();
}

async function revParse(repo: string, ref: string): Promise<string> {
  return (await runGit(['rev-parse', ref], { cwd: repo, env })).stdout.trim();
}

const head = (repo: string, branch = 'main') => revParse(repo, `refs/heads/${branch}`);

async function commit(work: string, file: string, text: string): Promise<string> {
  await writeFile(path.join(work, file), text);
  await git(work, 'add', file);
  await git(work, 'commit', '-q', '-m', `cambia ${file}`);
  return revParse(work, 'HEAD');
}

async function bareRemotes(group: string): Promise<Remotes> {
  const remotes = {} as Remotes;
  for (const p of PLATFORMS) {
    remotes[p] = path.join(tmp, group, `${p}.git`);
    await git(tmp, 'init', '-q', '--bare', '--initial-branch=main', remotes[p]);
  }
  return remotes;
}

const targetsOf = (remotes: Remotes) => PLATFORMS.map((platform) => ({ platform, remote: remotes[platform] }));

async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const { port } = probe.address() as AddressInfo;
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

async function api(
  method: string,
  route: string,
  body?: unknown,
  headers: Record<string, string> = { Authorization: `Bearer ${secrets.apiToken}` },
): Promise<{ status: number; data: any; headers: Headers }> {
  const res = await fetch(baseUrl + route, {
    method,
    headers: { ...headers, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  return { status: res.status, data: text ? JSON.parse(text) : null, headers: res.headers };
}

// Petición con cabeceras que fetch no deja fijar (Host), como las de un navegador tras un DNS rebinding.
function raw(method: string, route: string, headers: Record<string, string>, body = ''): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path: route, method, headers }, (res) => {
      res.resume();
      res.on('end', () => resolve(res.statusCode ?? 0));
    });
    req.on('error', reject);
    req.end(body);
  });
}

before(async () => {
  tmp = await mkdtemp(path.join(tmpdir(), 'minigit e2e '));
  const emptyConfig = path.join(tmp, 'gitconfig');
  await writeFile(emptyConfig, '');
  env = {
    ...process.env,
    GIT_CONFIG_GLOBAL: emptyConfig,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'Prueba',
    GIT_AUTHOR_EMAIL: 'prueba@example.com',
    GIT_COMMITTER_NAME: 'Prueba',
    GIT_COMMITTER_EMAIL: 'prueba@example.com',
  };
  // El servidor y sus hooks también deben ignorar la configuración global de git del usuario.
  Object.assign(process.env, { GIT_CONFIG_GLOBAL: emptyConfig, GIT_CONFIG_NOSYSTEM: '1' });

  port = await freePort();
  baseUrl = `http://127.0.0.1:${port}`;
  const config = loadConfig({ MINIGIT_PORT: String(port), MINIGIT_DATA_DIR: 'data' }, tmp);
  secrets = await loadSecrets(config);
  ({ server } = createMinigit({
    config,
    secrets,
    connectors: [new LocalConnector('github', 'GitHub'), new LocalConnector('gitlab', 'GitLab'), new LocalConnector('forgejo', 'Forgejo')],
    gitProtocols: ['file'],
  }));
  await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
});

after(async () => {
  await new Promise((resolve) => server?.close(resolve));
  await rm(tmp, { recursive: true, force: true });
});

describe('Minigit de extremo a extremo: push', () => {
  let remotes: Remotes;
  let pushUrl: string;
  let work: string;

  before(async () => {
    remotes = await bareRemotes('push');
    work = path.join(tmp, 'trabajo');
    await git(tmp, 'init', '-q', '--initial-branch=main', work);
  });

  it('ofrece los conectores incluidos', async () => {
    const { data } = await api('GET', '/api/connectors');
    assert.deepEqual(data.map((c: { id: string }) => c.id), [...PLATFORMS]);
  });

  it('crea el espejo y su repositorio local', async () => {
    const { status, data } = await api('POST', '/api/mirrors', { name: 'demo', targets: targetsOf(remotes) });
    assert.equal(status, 201, JSON.stringify(data));
    pushUrl = data.pushUrl;
    assert.ok(pushUrl.endsWith('/data/repos/demo.git'));

    const dup = await api('POST', '/api/mirrors', { name: 'DEMO', targets: targetsOf(remotes) });
    assert.equal(dup.status, 409, 'los nombres no distinguen mayúsculas');
  });

  it('un push a Minigit llega a todas las plataformas y el resultado sale en git push', async () => {
    const sha = await commit(work, 'a.txt', 'uno');
    const out = await git(work, 'push', pushUrl, 'main');
    assert.match(out, /Minigit: main -> [0-9a-f]{7}/);
    assert.match(out, /GitHub: ok/);
    assert.match(out, /Forgejo: ok/);
    assert.match(out, /Sincronizado en todas las plataformas/);
    for (const p of PLATFORMS) assert.equal(await head(remotes[p]), sha, p);

    const { data } = await api('GET', '/api/mirrors/demo');
    assert.equal(data.branches[0].status, 'in_sync');
    assert.equal(data.branches[0].base, sha);
  });

  it('si una plataforma no responde, queda pendiente y el reintento la completa', async () => {
    const before = await head(remotes.gitlab);
    const offline = remotes.gitlab + '-apagado';
    await rename(remotes.gitlab, offline);
    const sha = await commit(work, 'b.txt', 'dos');
    const out = await git(work, 'push', pushUrl, 'main');
    await rename(offline, remotes.gitlab);

    assert.match(out, /GitLab: falló/);
    assert.match(out, /Cambio pendiente/);
    assert.equal(await head(remotes.github), sha);
    assert.equal(await head(remotes.forgejo), sha);
    assert.equal(await head(remotes.gitlab), before);

    const pending = await api('GET', '/api/mirrors/demo');
    assert.equal(pending.data.branches[0].status, 'pending');
    assert.equal(pending.data.branches[0].base, before);

    const retry = await api('POST', '/api/mirrors/demo/retry', { branch: 'main' });
    assert.equal(retry.data.status, 'in_sync');
    assert.equal(await head(remotes.gitlab), sha);
  });

  it('si una plataforma tiene commits propios, marca divergencia y no sobrescribe nada', async () => {
    const other = path.join(tmp, 'otro');
    await git(tmp, 'clone', '-q', remotes.gitlab, other);
    const theirs = await commit(other, 'c.txt', 'solo en gitlab');
    await git(other, 'push', '-q', 'origin', 'main');

    const ours = await commit(work, 'd.txt', 'solo en minigit');
    const out = await git(work, 'push', pushUrl, 'main');
    assert.match(out, /GitLab: rechazado/);
    assert.match(out, /Divergencia/);
    assert.equal(await head(remotes.github), ours);
    assert.equal(await head(remotes.gitlab), theirs);

    const { data } = await api('GET', '/api/mirrors/demo');
    assert.equal(data.branches[0].status, 'diverged');
    assert.deepEqual(data.branches[0].pending.failed, ['gitlab']);
  });

  it('el repositorio de Minigit rechaza push forzados y borrados de ramas', async () => {
    const before = await head(remotes.github);
    await git(work, 'commit', '-q', '--amend', '-m', 'historia reescrita');
    const forced = await runGit(['push', '--force', pushUrl, 'main'], { cwd: work, env });
    assert.notEqual(forced.code, 0);
    assert.match(forced.stderr, /non-fast-forward|denying/);
    const deleted = await runGit(['push', pushUrl, ':main'], { cwd: work, env });
    assert.notEqual(deleted.code, 0);
    assert.equal(await head(remotes.github), before);
    await git(work, 'reset', '-q', '--hard', 'HEAD@{1}');
  });

  it('no acepta como commit el hash de una etiqueta anotada', async () => {
    await git(work, 'tag', '-a', 'anotada', '-m', 'anotada');
    await git(work, 'push', '-q', pushUrl, 'anotada');
    const tagSha = await revParse(work, 'refs/tags/anotada');
    const r = await api('POST', '/api/mirrors/demo/push', { branch: 'desde-etiqueta', commit: tagSha });
    assert.equal(r.status, 400);
    const { data } = await api('GET', '/api/mirrors/demo');
    assert.ok(!data.branches.some((b: { branch: string }) => b.branch === 'desde-etiqueta'));
  });

  it('las etiquetas subidas a Minigit se replican en todas las plataformas', async () => {
    await git(work, 'tag', 'v2.0');
    const out = await git(work, 'push', pushUrl, 'v2.0');
    assert.match(out, /Minigit: etiquetas/);
    const tagged = await revParse(work, 'refs/tags/v2.0^{commit}');
    for (const p of PLATFORMS) assert.equal(await revParse(remotes[p], 'refs/tags/v2.0^{commit}'), tagged, p);
  });

  it('la API rechaza peticiones de otras webs y entradas no válidas', async () => {
    const foreign = await api('GET', '/api/mirrors', undefined, {
      Authorization: `Bearer ${secrets.apiToken}`,
      Origin: 'https://malicioso.example',
    });
    assert.equal(foreign.status, 403);
    const bad = await api('POST', '/api/mirrors/demo/push', { branch: 'main', commit: 'xyz' });
    assert.equal(bad.status, 400);
    const missing = await api('GET', '/api/mirrors/nada');
    assert.equal(missing.status, 404);
    const unknown = await api('POST', '/api/mirrors', {
      name: 'raro',
      targets: [{ platform: 'github', remote: 'a' }, { platform: 'inventada', remote: 'b' }],
    });
    assert.equal(unknown.status, 400);
    const page = await fetch(baseUrl + '/');
    assert.equal(page.headers.get('referrer-policy'), 'no-referrer');
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-security-policy') ?? '', /default-src 'self'/);
  });
});

describe('Minigit de extremo a extremo: seguridad', () => {
  it('rechaza peticiones dirigidas a otro host (DNS rebinding), aunque lleven el token', async () => {
    const status = await raw('GET', '/api/mirrors', {
      Host: `malicioso.example:${port}`,
      Origin: `http://malicioso.example:${port}`,
      Authorization: `Bearer ${secrets.apiToken}`,
    });
    assert.equal(status, 403);
    assert.equal(await raw('GET', '/', { Host: `malicioso.example:${port}` }), 403);
    assert.equal(await raw('GET', '/healthz', { Host: 'cualquiera' }), 200);
  });

  it('el inicio de sesión sin autenticar no acepta cuerpos grandes', async () => {
    const big = await api('POST', '/api/session', { token: 'x'.repeat(10_000) }, {});
    assert.equal(big.status, 413);
  });

  it('sin token, o con uno incorrecto, la API no responde', async () => {
    assert.equal((await api('GET', '/api/mirrors', undefined, {})).status, 401);
    assert.equal((await api('GET', '/api/mirrors', undefined, { Authorization: 'Bearer incorrecto' })).status, 401);
    assert.equal((await api('GET', '/api/mirrors', undefined, { Authorization: `Bearer ${secrets.hookToken}` })).status, 401);
  });

  it('el receptor del hook solo acepta el token del hook', async () => {
    const body = `${'0'.repeat(40)} ${'a'.repeat(40)} refs/heads/main\n`;
    const post = (token: string) =>
      fetch(`${baseUrl}/api/mirrors/demo/receive`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'text/plain' },
        body,
      });
    assert.equal((await post(secrets.apiToken)).status, 401);
    assert.equal((await post('incorrecto')).status, 401);
  });

  it('la interfaz entra con el token y recibe una cookie de sesión', async () => {
    assert.equal((await api('POST', '/api/session', { token: 'incorrecto' }, {})).status, 401);
    const login = await api('POST', '/api/session', { token: secrets.apiToken }, {});
    assert.equal(login.status, 204);
    const setCookie = login.headers.get('set-cookie') ?? '';
    assert.match(setCookie, /HttpOnly; SameSite=Strict/);
    const cookie = setCookie.split(';')[0]!;
    assert.equal((await api('GET', '/api/mirrors', undefined, { Cookie: cookie })).status, 200);
    assert.equal((await api('GET', '/api/session', undefined, { Cookie: cookie })).data.authenticated, true);
    const logout = await api('DELETE', '/api/session', undefined, { Cookie: cookie });
    assert.match(logout.headers.get('set-cookie') ?? '', /Max-Age=0/);
  });

  it('el token del hook no queda escrito en el hook', async () => {
    const { readFile } = await import('node:fs/promises');
    const hook = await readFile(path.join(tmp, 'data', 'repos', 'demo.git', 'hooks', 'post-receive'), 'utf8');
    assert.ok(!hook.includes(secrets.hookToken));
    assert.ok(!hook.includes(secrets.apiToken));
  });
});

describe('Minigit de extremo a extremo: primera migración', () => {
  let remotes: Remotes;
  let main: string;
  let dev: string;

  before(async () => {
    remotes = await bareRemotes('migracion');
    // El proyecto ya existe en Forgejo, con dos ramas y una etiqueta; las demás plataformas están vacías.
    const origin = path.join(tmp, 'origen');
    await git(tmp, 'clone', '-q', remotes.forgejo, origin);
    await git(origin, 'checkout', '-q', '-b', 'main');
    main = await commit(origin, 'readme.md', 'hola');
    await git(origin, 'tag', 'v1.0');
    await git(origin, 'checkout', '-q', '-b', 'dev');
    dev = await commit(origin, 'dev.txt', 'en desarrollo');
    await git(origin, 'push', '-q', 'origin', 'main', 'dev', '--tags');
  });

  it('copia todas las ramas y etiquetas del origen a las demás plataformas', async () => {
    const created = await api('POST', '/api/mirrors', { name: 'migrado', targets: targetsOf(remotes) });
    assert.equal(created.status, 201);

    const { status, data } = await api('POST', '/api/mirrors/migrado/migrate', { source: 'forgejo' });
    assert.equal(status, 200, JSON.stringify(data));
    assert.deepEqual(
      data.branches.map((b: { branch: string; status: string }) => [b.branch, b.status]).sort(),
      [['dev', 'in_sync'], ['main', 'in_sync']],
    );
    assert.deepEqual(data.tags.map((x: { platform: string; result: string }) => [x.platform, x.result]), [
      ['github', 'ok'],
      ['gitlab', 'ok'],
    ]);
    for (const p of ['github', 'gitlab'] as const) {
      assert.equal(await head(remotes[p], 'main'), main, p);
      assert.equal(await head(remotes[p], 'dev'), dev, p);
      assert.equal(await revParse(remotes[p], 'refs/tags/v1.0^{commit}'), main, p);
    }
  });

  it('no se puede repetir, y después los push siguen desde la referencia común', async () => {
    const again = await api('POST', '/api/mirrors/migrado/migrate', { source: 'forgejo' });
    assert.equal(again.status, 409);

    const { data: mirror } = await api('GET', '/api/mirrors/migrado');
    const work = path.join(tmp, 'trabajo-migrado');
    await git(tmp, 'clone', '-q', mirror.pushUrl, work);
    await git(work, 'checkout', '-q', 'dev');
    const sha = await commit(work, 'nuevo.txt', 'después de migrar');
    const out = await git(work, 'push', 'origin', 'dev');
    assert.match(out, /Sincronizado en todas las plataformas/);
    for (const p of PLATFORMS) assert.equal(await head(remotes[p], 'dev'), sha, p);
  });
});
