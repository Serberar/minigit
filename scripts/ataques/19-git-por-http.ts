// Ataques al push y clone por HTTP (/git/<espejo>.git).
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';

const root = new URL('../../', import.meta.url).href;
const { createMinigit } = await import(root + 'src/bootstrap.ts');
const { loadConfig } = await import(root + 'src/infrastructure/config/config.ts');
const { loadSecrets } = await import(root + 'src/infrastructure/config/secrets.ts');
const { runGit } = await import(root + 'src/infrastructure/out/git/run-git.ts');
const { LocalConnector } = await import(root + 'test/support/local-connector.ts');

const tmp = await mkdtemp(path.join(tmpdir(), 'mg-a19-'));
const cfg = path.join(tmp, 'gitconfig');
await writeFile(cfg, '[user]\n\tname = x\n\temail = x@x\n');
Object.assign(process.env, { GIT_CONFIG_GLOBAL: cfg, GIT_CONFIG_NOSYSTEM: '1' });
const internal: string[] = [];
console.error = (...a: unknown[]) => internal.push(String(a[1] ?? a[0]).split('\n')[0]!.slice(0, 160));
console.warn = () => undefined;
const env = { GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: '' };
const g = (cwd: string, ...a: string[]) => runGit(a, { cwd, env });

const port = 4970;
const base = `http://127.0.0.1:${port}`;
const config = loadConfig({ MINIGIT_PORT: String(port), MINIGIT_DATA_DIR: 'data', MINIGIT_PUBLIC_URL: base }, tmp);
const secrets = await loadSecrets(config);
const { server } = createMinigit({ config, secrets, gitProtocols: ['file'], connectors: [new LocalConnector('uno', 'Uno'), new LocalConnector('dos', 'Dos')] });
await new Promise<void>((r) => server.listen(port, '127.0.0.1', r));
const url = (password: string) => `http://u:${encodeURIComponent(password)}@127.0.0.1:${port}/git/demo.git`;

const targets = [];
for (const p of ['uno', 'dos']) {
  const r = path.join(tmp, 'r', `${p}.git`);
  await g(tmp, 'init', '-q', '--bare', '--initial-branch=main', r);
  targets.push({ platform: p, remote: r });
}
await fetch(`${base}/api/mirrors`, { method: 'POST', headers: { Authorization: `Bearer ${secrets.apiToken}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'demo', targets }) });
const work = path.join(tmp, 'w');
await g(tmp, 'init', '-q', '--initial-branch=main', work);
await writeFile(path.join(work, 'a'), 'a');
await g(work, 'add', '.');
await g(work, 'commit', '-q', '-m', 'a');
await g(work, 'push', '-q', url(secrets.apiToken), 'main');

// 1) Rutas raras con el token correcto.
{
  const results: string[] = [];
  for (const p of ['/git/demo.git%2f..%2f..%2fsecrets/info/refs', '/git/demo.git/info/refs%00', '/git/demo.git//info/refs', '/git/demo.git/info/refs/../../config', '/git/.git/info/refs', '/git/demo.gitx/info/refs', '/git']) {
    const r = await fetch(`${base}${p}?service=git-upload-pack`, { headers: { Authorization: `Bearer ${secrets.apiToken}` } });
    results.push(`${p}=${r.status}`);
  }
  console.log(`1) rutas raras -> ${results.join(', ')}`);
}

// 2) Clone con el protocolo v2 y con el v0.
{
  const v2 = await g(tmp, '-c', 'protocol.version=2', 'clone', '-q', url(secrets.apiToken), path.join(tmp, 'c2'));
  const v0 = await g(tmp, '-c', 'protocol.version=0', 'clone', '-q', url(secrets.apiToken), path.join(tmp, 'c0'));
  console.log(`2) clone protocolo v2 -> ${v2.code}; v0 -> ${v0.code}`);
}

// 3) 10 push simultáneos por HTTP, cada uno a su rama.
{
  const t0 = Date.now();
  const results = await Promise.all(Array.from({ length: 10 }, async (_, i) => {
    const w = path.join(tmp, `p${i}`);
    await g(tmp, 'clone', '-q', url(secrets.apiToken), w);
    await g(w, 'checkout', '-q', '-b', `rama-${i}`);
    await writeFile(path.join(w, `f${i}`), String(i));
    await g(w, 'add', '.');
    await g(w, 'commit', '-q', '-m', `c${i}`);
    return (await g(w, 'push', '-q', 'origin', `rama-${i}`)).code;
  }));
  const view = await (await fetch(`${base}/api/mirrors/demo`, { headers: { Authorization: `Bearer ${secrets.apiToken}` } })).json() as { branches: { branch: string; status: string }[] };
  const synced = view.branches.filter((b) => b.branch.startsWith('rama-') && b.status === 'in_sync').length;
  console.log(`3) 10 push simultáneos -> ${results.filter((c) => c === 0).length}/10 aceptados, ${synced}/10 sincronizados, ${Date.now() - t0} ms`);
}

// 4) Clientes que cortan a mitad de un push: ¿quedan procesos de git colgados?
{
  const countGit = () => {
    try {
      const out = execFileSync('tasklist', ['/FI', 'IMAGENAME eq git.exe', '/NH'], { encoding: 'utf8' });
      return out.split('\n').filter((l) => l.toLowerCase().startsWith('git.exe')).length;
    } catch {
      return -1;
    }
  };
  const before = countGit();
  const auth = Buffer.from(`u:${secrets.apiToken}`).toString('base64');
  for (let i = 0; i < 20; i++) {
    const s = connect(port, '127.0.0.1');
    s.on('error', () => undefined);
    s.write(`POST /git/demo.git/git-receive-pack HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nAuthorization: Basic ${auth}\r\nContent-Type: application/x-git-receive-pack-request\r\nContent-Length: 100000\r\n\r\n0000`);
    setTimeout(() => s.destroy(), 100);
  }
  await new Promise((r) => setTimeout(r, 2000));
  const after = countGit();
  const health = await fetch(`${base}/healthz`).then((r) => r.status);
  console.log(`4) 20 push cortados a mitad -> procesos git antes ${before}, después ${after}; servidor ${health}`);
}

// 5) Fuerza bruta de la contraseña por git.
{
  const statuses = new Map<number, number>();
  for (let i = 0; i < 15; i++) {
    const r = await fetch(`${base}/git/demo.git/info/refs?service=git-upload-pack`, { headers: { Authorization: `Basic ${Buffer.from(`u:intento-${i}`).toString('base64')}` } });
    statuses.set(r.status, (statuses.get(r.status) ?? 0) + 1);
  }
  console.log(`5) 15 contraseñas falsas por git -> ${JSON.stringify(Object.fromEntries(statuses))}`);
}

console.log(`errores internos: ${internal.length}`, internal.slice(0, 3));
server.close();
server.closeAllConnections?.();
await rm(tmp, { recursive: true, force: true }).catch(() => undefined);
process.exit(0);
