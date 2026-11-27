// Segunda ronda de ataques.
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { connect, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';

const root = new URL('../../', import.meta.url).href;
const { createMinigit } = await import(root + 'src/bootstrap.ts');
const { loadConfig } = await import(root + 'src/infrastructure/config/config.ts');
const { loadSecrets } = await import(root + 'src/infrastructure/config/secrets.ts');
const { runGit } = await import(root + 'src/infrastructure/out/git/run-git.ts');
const { LocalConnector } = await import(root + 'test/support/local-connector.ts');

const tmp = await mkdtemp(path.join(tmpdir(), 'mg-r2-'));
const cfg = path.join(tmp, 'gitconfig');
await writeFile(cfg, '[user]\n\tname = x\n\temail = x@x\n');
Object.assign(process.env, { GIT_CONFIG_GLOBAL: cfg, GIT_CONFIG_NOSYSTEM: '1' });
const g = (cwd: string, ...a: string[]) => runGit(a, { cwd });
const internal: string[] = [];
console.error = (...a: unknown[]) => internal.push(String(a[1] ?? a[0]).split('\n')[0]!.slice(0, 160));
console.warn = () => undefined;
const warnings: string[] = [];
process.on('warning', (w) => warnings.push(`${w.name}: ${w.message.slice(0, 120)}`));
let crashed = '';
process.on('uncaughtException', (e) => (crashed = e.message));
process.on('unhandledRejection', (e) => (crashed = String(e)));

const port = 4971;
const config = loadConfig({ MINIGIT_PORT: String(port), MINIGIT_DATA_DIR: 'data' }, tmp);
const secrets = await loadSecrets(config);
const { server } = createMinigit({
  config, secrets, gitProtocols: ['file'],
  connectors: [new LocalConnector('github', 'GitHub'), new LocalConnector('gitlab', 'GitLab')],
});
await new Promise<void>((r) => server.listen(port, '127.0.0.1', r));
const base = `http://127.0.0.1:${port}`;
const AUTH = { Authorization: `Bearer ${secrets.apiToken}` };
const api = async (method: string, p: string, body?: unknown) => {
  const res = await fetch(base + p, { method, headers: { ...AUTH, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  return { status: res.status, text: await res.text() };
};
const mb = () => Math.round(process.memoryUsage().rss / 1024 / 1024);

// A) Memoria sin autenticar: 300 conexiones enviando 1 MB cada una al inicio de sesión.
{
  const before = mb();
  const body = JSON.stringify({ token: 'x'.repeat(1024 * 1024 - 20) });
  let peak = before;
  const timer = setInterval(() => (peak = Math.max(peak, mb())), 20);
  const t0 = Date.now();
  const results = await Promise.all(Array.from({ length: 300 }, () =>
    fetch(`${base}/api/session`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body }).then((r) => r.status).catch((e) => e.message)));
  clearInterval(timer);
  console.log(`A) 300 x 1 MB sin token al login: memoria ${before} -> pico ${peak} MB, ${Date.now() - t0} ms, estados ${[...new Set(results)]}`);
}

// B) Slowloris: 1000 conexiones que nunca terminan sus cabeceras. ¿Sigue respondiendo?
{
  const sockets: Socket[] = [];
  for (let i = 0; i < 1000; i++) {
    const s = connect(port, '127.0.0.1');
    s.on('error', () => undefined);
    s.write(`GET / HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nX-a: `);
    sockets.push(s);
  }
  await new Promise((r) => setTimeout(r, 1500));
  const t0 = Date.now();
  const r = await fetch(`${base}/healthz`).then((x) => x.status).catch((e) => e.message);
  console.log(`B) con 1000 conexiones colgadas, /healthz -> ${r} en ${Date.now() - t0} ms; conexiones abiertas en el servidor: ${await new Promise((res) => server.getConnections((_e: unknown, n: number) => res(n)))}`);
  for (const s of sockets) s.destroy();
}

// C) JSON muy anidado (con token): ¿desborda la pila?
{
  const depth = 400_000;
  const nested = '{"name":' + '['.repeat(depth) + ']'.repeat(depth) + '}';
  const r = await fetch(`${base}/api/mirrors`, { method: 'POST', headers: { ...AUTH, 'Content-Type': 'application/json' }, body: nested });
  console.log(`C) JSON con ${depth} niveles -> ${r.status} ${(await r.text()).slice(0, 80)}`);
}

// D) Cliente que corta a mitad del cuerpo.
{
  const before = internal.length;
  for (let i = 0; i < 20; i++) {
    const s = connect(port, '127.0.0.1');
    s.on('error', () => undefined);
    s.write(`POST /api/mirrors HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nAuthorization: Bearer ${secrets.apiToken}\r\nContent-Type: application/json\r\nContent-Length: 1000\r\n\r\n{"name":`);
    setTimeout(() => s.destroy(), 50);
  }
  await new Promise((r) => setTimeout(r, 500));
  console.log(`D) 20 clientes que cortan a mitad: errores internos registrados ${internal.length - before}${internal.length > before ? ` (${internal.at(-1)})` : ''}`);
}

// Preparar un espejo con repositorio real.
const remote = async (n: string) => { const p = path.join(tmp, 'r', `${n}.git`); await g(tmp, 'init', '-q', '--bare', '--initial-branch=main', p); return p; };
const work = path.join(tmp, 'w');
await g(tmp, 'init', '-q', '--initial-branch=main', work);
await writeFile(path.join(work, 'a'), 'a');
await g(work, 'add', '.');
await g(work, 'commit', '-q', '-m', 'a');
await g(work, 'tag', '-a', 'v1', '-m', 'anotada');
const created = JSON.parse((await api('POST', '/api/mirrors', { name: 'm', targets: [{ platform: 'github', remote: await remote('m-a') }, { platform: 'gitlab', remote: await remote('m-b') }] })).text);
await g(work, 'push', '-q', created.pushUrl, 'main', 'v1');

// E) Enviar como commit el hash de una etiqueta anotada, de un árbol y de un blob.
{
  const tagSha = (await g(work, 'rev-parse', 'v1')).stdout.trim();
  const treeSha = (await g(work, 'rev-parse', 'HEAD^{tree}')).stdout.trim();
  const blobSha = (await g(work, 'rev-parse', 'HEAD:a')).stdout.trim();
  for (const [what, sha] of [['etiqueta anotada', tagSha], ['árbol', treeSha], ['blob', blobSha]]) {
    const r = await api('POST', '/api/mirrors/m/push', { branch: `prueba-${what.split(' ')[0]}`, commit: sha });
    console.log(`E) push con el hash de un ${what} -> ${r.status} ${r.text.slice(0, 110)}`);
  }
}

// F) Ramas que solo se diferencian en mayúsculas (Windows no distingue en disco).
{
  await g(work, 'checkout', '-q', '-b', 'Feature');
  await writeFile(path.join(work, 'b'), 'b');
  await g(work, 'add', '.');
  await g(work, 'commit', '-q', '-m', 'b');
  const p1 = await g(work, 'push', created.pushUrl, 'Feature');
  await g(work, 'checkout', '-q', '-b', 'feature', 'main');
  await writeFile(path.join(work, 'c'), 'c');
  await g(work, 'add', '.');
  await g(work, 'commit', '-q', '-m', 'c');
  const p2 = await g(work, 'push', created.pushUrl, 'feature');
  const state = JSON.parse((await api('GET', '/api/mirrors/m')).text);
  console.log(`F) push de "Feature" -> ${p1.code}; push de "feature" -> ${p2.code}: ${(p2.stderr.split('\n').find((l: string) => /error|fatal|Minigit/.test(l)) ?? '').slice(0, 120)}`);
  console.log(`   ramas en el estado: ${state.branches.map((b: { branch: string; status: string }) => `${b.branch}=${b.status}`).join(', ')}`);
}

// G) Primera migración desde un origen con una rama de más de 255 caracteres.
{
  const src = await remote('src');
  const w2 = path.join(tmp, 'w2');
  await g(tmp, 'clone', '-q', src, w2);
  await g(w2, 'checkout', '-q', '-b', 'main');
  await writeFile(path.join(w2, 'x'), 'x');
  await g(w2, 'add', '.');
  await g(w2, 'commit', '-q', '-m', 'x');
  const long = 'larga/' + 'x'.repeat(260);
  await g(w2, 'branch', long);
  const pushLong = await g(w2, 'push', '-q', 'origin', 'main', long);
  const mig = JSON.parse((await api('POST', '/api/mirrors', { name: 'mig', targets: [{ platform: 'github', remote: src }, { platform: 'gitlab', remote: await remote('mig-b') }] })).text);
  const r1 = await api('POST', '/api/mirrors/mig/migrate', { source: 'github' });
  const r2 = await api('POST', '/api/mirrors/mig/migrate', { source: 'github' });
  console.log(`G) origen con rama de ${long.length} caracteres (push al origen: ${pushLong.code}) -> migrar: ${r1.status} ${r1.text.slice(0, 90)}`);
  console.log(`   segundo intento -> ${r2.status} ${r2.text.slice(0, 120)}`);
  void mig;
}

console.log(`errores internos: ${internal.length}`, internal.slice(-3));
console.log(`avisos de Node: ${warnings.length}`, warnings.slice(0, 2));
console.log(`caída del proceso: ${crashed || 'no'}`);
server.close();
server.closeAllConnections?.();
await rm(tmp, { recursive: true, force: true }).catch(() => undefined);
process.exit(0);
