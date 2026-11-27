// Fuzzer de la API: peticiones aleatorias con el token válido. Un 500 o un error interno es un fallo.
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { Agent, request } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';

const root = new URL('../../', import.meta.url).href;
const { createMinigit } = await import(root + 'src/bootstrap.ts');
const { loadConfig } = await import(root + 'src/infrastructure/config/config.ts');
const { loadSecrets } = await import(root + 'src/infrastructure/config/secrets.ts');
const { LocalConnector } = await import(root + 'test/support/local-connector.ts');
const { runGit } = await import(root + 'src/infrastructure/out/git/run-git.ts');

const tmp = await mkdtemp(path.join(tmpdir(), 'mg-fuzz-'));
const cfg = path.join(tmp, 'gitconfig');
await writeFile(cfg, '[user]\n\tname = x\n\temail = x@x\n');
Object.assign(process.env, { GIT_CONFIG_GLOBAL: cfg, GIT_CONFIG_NOSYSTEM: '1' });
const internal: string[] = [];
console.error = (...a: unknown[]) => internal.push(String(a[1] ?? a[0]).split('\n')[0]!.slice(0, 200));
console.warn = () => undefined;
const port = 4978;
const agent = new Agent({ keepAlive: true, maxSockets: 2 });
const send = (method: string, url: string, headers: Record<string, string>, body?: string) =>
  new Promise<{ status: number; text: string }>((resolve, reject) => {
    const req = request(url, { method, headers, agent }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (d) => (text += d));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, text }));
    });
    req.on('error', reject);
    req.setTimeout(8000, () => req.destroy(new Error(`sin respuesta en 8 s: ${method} ${url} ${String(body).slice(0, 60)}`)));
    req.end(body);
  });
const config = loadConfig({ MINIGIT_PORT: String(port), MINIGIT_DATA_DIR: 'data' }, tmp);
const secrets = await loadSecrets(config);
const { server } = createMinigit({ config, secrets, gitProtocols: ['file'], connectors: [new LocalConnector('github', 'GitHub'), new LocalConnector('gitlab', 'GitLab')] });
await new Promise<void>((r) => server.listen(port, '127.0.0.1', r));

let seed = Number(process.env.SEED ?? 12345);
const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)]!;
const strings = ['', 'a', 'demo', 'DEMO', 'main', 'github', 'gitlab', 'forgejo', 'constructor', '__proto__', 'toString', '..', '.', '-x', 'a/b', '%2e', 'ñ', '✓', '\u202e', '\u0000', 'x'.repeat(300), 'a'.repeat(40), 'b'.repeat(64), 'https://github.com/u/r.git', 'git@github.com:u/r.git', 'https://gitlab.com/u/r.git', 'https://codeberg.org/u/r.git', '0'.repeat(40), 'refs/heads/main', 'null', 'true', '1e999'];
const value = (depth = 0): unknown => {
  const r = rnd();
  if (depth > 3 || r < 0.45) return pick(strings);
  if (r < 0.55) return Math.floor(rnd() * 1e6) - 5e5;
  if (r < 0.6) return pick([null, true, false, 1.5, -0, Number.MAX_SAFE_INTEGER]);
  if (r < 0.8) return Array.from({ length: Math.floor(rnd() * 4) }, () => value(depth + 1));
  const o: Record<string, unknown> = {};
  for (let i = 0; i < Math.floor(rnd() * 4); i++) o[pick(['name', 'targets', 'platform', 'remote', 'branch', 'commit', 'source', 'token', pick(strings)])] = value(depth + 1);
  return o;
};
const body = (): unknown => {
  const r = rnd();
  if (r < 0.15) return { name: pick(strings), targets: [{ platform: pick(['github', 'gitlab', 'forgejo', pick(strings)]), remote: pick(strings) }, { platform: pick(['github', 'gitlab', 'forgejo']), remote: pick(strings) }] };
  if (r < 0.25) return { branch: pick(strings), commit: pick(strings) };
  if (r < 0.3) return { source: pick(strings) };
  return value();
};

// Unos espejos válidos para que las rutas lleguen al fondo.
const g = (cwd: string, ...a: string[]) => runGit(a, { cwd });
const work = path.join(tmp, 'w');
await g(tmp, 'init', '-q', '--initial-branch=main', work);
await writeFile(path.join(work, 'a'), 'a');
await g(work, 'add', '.');
await g(work, 'commit', '-q', '-m', 'a');
await g(work, 'tag', 'v1');
for (const n of ['demo', 'otro']) {
  const remotes = [];
  for (const p of ['github', 'gitlab']) {
    const r = path.join(tmp, 'r', `${n}-${p}.git`);
    await g(tmp, 'init', '-q', '--bare', '--initial-branch=main', r);
    remotes.push({ platform: p, remote: r });
  }
  await send('POST', `http://127.0.0.1:${port}/api/mirrors`, { Authorization: `Bearer ${secrets.apiToken}`, 'Content-Type': 'application/json' }, JSON.stringify({ name: n, targets: remotes }));
  if (n === 'demo') await g(work, 'push', '-q', path.join(tmp, 'data', 'repos', 'demo.git'), 'main', 'v1');
}
// El origen de "otro" tiene contenido, para que una migración pueda funcionar.
await g(work, 'push', '-q', path.join(tmp, 'r', 'otro-github.git'), 'main');
const head = (await g(work, 'rev-parse', 'HEAD')).stdout.trim();
strings.push(head, 'github', 'gitlab');

const failures: string[] = [];
const statuses = new Map<number, number>();
const N = Number(process.env.N ?? 400);
for (let i = 0; i < N; i++) {
  const method = pick(['GET', 'POST', 'POST', 'POST', 'DELETE', 'PUT', 'HEAD', 'OPTIONS', 'PATCH']);
  const segs = ['api', pick(['mirrors', 'mirrors', 'mirrors', 'connectors', pick(strings)])];
  if (rnd() < 0.8) segs.push(encodeURIComponent(pick(['demo', 'otro', 'demo', pick(strings)])));
  if (rnd() < 0.7) segs.push(pick(['push', 'retry', 'migrate', 'tags', 'sync', 'receive', pick(strings)]));
  if (rnd() < 0.05) segs.push(pick(strings));
  const url = `http://127.0.0.1:${port}/${segs.join('/')}${rnd() < 0.1 ? '?' + pick(strings) : ''}`;
  const headers: Record<string, string> = {};
  const seen = new URL(url).pathname.split('/').filter(Boolean).map((p) => { try { return decodeURIComponent(p); } catch { return p; } });
  const isReceive = seen.length === 4 && seen[1] === 'mirrors' && seen[3] === 'receive';
  headers['Authorization'] = `Bearer ${isReceive ? secrets.hookToken : secrets.apiToken}`;
  const ct = pick(['application/json', 'application/json; charset=utf-8', 'text/plain', 'application/x-www-form-urlencoded', '']);
  if (ct) headers['Content-Type'] = ct;
  let payload: string | undefined;
  if (method !== 'GET' && method !== 'HEAD') {
    const b = body();
    payload = rnd() < 0.1 ? String(pick(strings)) : JSON.stringify(b);
  }
  try {
    const res = await send(method, url, headers, payload);
    const text = res.text;
    statuses.set(res.status, (statuses.get(res.status) ?? 0) + 1);
    if (res.status >= 500) failures.push(`${method} ${url.slice(22, 90)} ${payload?.slice(0, 80)} -> ${res.status} ${text.slice(0, 80)}`);
  } catch (error) {
    failures.push(`${method} ${url.slice(22, 90)} -> excepción ${(error as Error).message}`);
  }
}
console.log(`${N} peticiones: ${JSON.stringify(Object.fromEntries([...statuses].sort((a, b) => a[0] - b[0])))}`);
console.log(`respuestas 5xx o excepciones: ${failures.length}`);
for (const f of failures.slice(0, 8)) console.log('  ' + f);
console.log(`errores internos registrados: ${internal.length}`);
for (const e of [...new Set(internal)].slice(0, 5)) console.log('  ' + e);
const health = (await send('GET', `http://127.0.0.1:${port}/healthz`, {})).status;
console.log(`servidor vivo al final: ${health}`);
server.close();
server.closeAllConnections?.();
await rm(tmp, { recursive: true, force: true }).catch(() => undefined);
process.exit(0);
