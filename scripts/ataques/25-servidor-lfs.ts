// Ataques al servidor Git LFS de Minigit: subidas simultáneas del mismo objeto, subidas cortadas a mitad,
// contenido falso, rutas raras, lotes enormes, descargas durante la subida. Invariantes: todo objeto visible
// tiene el contenido que dice su nombre, no quedan temporales de subidas cortadas y no hay errores 5xx.
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';

const root = new URL('../../', import.meta.url).href;
const { createMinigit } = await import(root + 'src/bootstrap.ts');
const { loadConfig } = await import(root + 'src/infrastructure/config/config.ts');
const { loadSecrets } = await import(root + 'src/infrastructure/config/secrets.ts');
const { runGit } = await import(root + 'src/infrastructure/out/git/run-git.ts');
const { LocalConnector } = await import(root + 'test/support/local-connector.ts');

const tmp = await mkdtemp(path.join(tmpdir(), 'mg-r25-'));
await writeFile(path.join(tmp, 'gitconfig'), '[user]\n\tname = x\n\temail = x@x\n');
Object.assign(process.env, { GIT_CONFIG_GLOBAL: path.join(tmp, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1' });
const internal: unknown[] = [];
console.warn = () => undefined;
console.error = (...a: unknown[]) => void internal.push(a);
const port = 4995;
const base = `http://127.0.0.1:${port}`;
const config = loadConfig({ MINIGIT_PORT: String(port), MINIGIT_DATA_DIR: 'data', MINIGIT_MAX_PUSH_MB: '2' }, tmp);
const secrets = await loadSecrets(config);
const { server } = createMinigit({ config, secrets, gitProtocols: ['file'], connectors: [new LocalConnector('uno', 'Uno'), new LocalConnector('dos', 'Dos')] });
await new Promise<void>((r) => server.listen(port, '127.0.0.1', r));
const auth = `Basic ${Buffer.from(`x:${secrets.apiToken}`).toString('base64')}`;
for (const p of ['uno', 'dos']) await runGit(['init', '-q', '--bare', path.join(tmp, 'r', `${p}.git`)]);
await fetch(`${base}/api/mirrors`, {
  method: 'POST',
  headers: { Authorization: `Bearer ${secrets.apiToken}`, 'Content-Type': 'application/json' },
  body: JSON.stringify({ name: 'm', targets: ['uno', 'dos'].map((p) => ({ platform: p, remote: path.join(tmp, 'r', `${p}.git`) })) }),
});
const repo = path.join(tmp, 'data', 'repos', 'm.git');
const oidOf = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const url = (oid: string, mirror = 'm') => `${base}/git/${mirror}.git/info/lfs/objects/${oid}`;
const statuses: number[] = [];
const put = async (oid: string, body: Buffer | string) => {
  const r = await fetch(url(oid), { method: 'PUT', headers: { Authorization: auth }, body });
  statuses.push(r.status);
  return r.status;
};

// 1. Veinte subidas simultáneas del mismo objeto, con descargas a la vez.
const blob = Buffer.alloc(512 * 1024, 7);
const oid = oidOf(blob);
const same = await Promise.all([
  ...Array.from({ length: 20 }, () => put(oid, blob)),
  ...Array.from({ length: 10 }, async () => {
    const r = await fetch(url(oid), { headers: { Authorization: auth } });
    statuses.push(r.status);
    const body = Buffer.from(await r.arrayBuffer());
    // Una descarga con éxito tiene que ser el objeto entero.
    return r.status === 200 && oidOf(body) !== oid ? -1 : r.status;
  }),
]);

// 2. Subidas cortadas a mitad (el cliente se va).
const cut = async (target: string) =>
  new Promise<void>((resolve) => {
    const req = request(url(target), { method: 'PUT', headers: { Authorization: auth, 'Content-Length': String(1024 * 1024) } });
    req.on('error', () => resolve());
    req.write(Buffer.alloc(100 * 1024, 1));
    setTimeout(() => {
      req.destroy();
      resolve();
    }, 100);
  });
const cutOid = oidOf(Buffer.alloc(1024 * 1024, 1));
await Promise.all(Array.from({ length: 10 }, () => cut(cutOid)));

// 3. Contenido falso, objetos demasiado grandes, rutas raras, lotes enormes.
const fake = await put(oidOf(Buffer.from('verdad')), 'mentira');
// Demasiado grande: solo las cabeceras (el servidor responde sin leer el cuerpo).
const tooBig = await new Promise<number>((resolve) => {
  const req = request(url(oidOf(Buffer.alloc(3 * 1024 * 1024))), {
    method: 'PUT',
    headers: { Authorization: auth, 'Content-Length': String(3 * 1024 * 1024) },
  });
  req.on('response', (res) => {
    statuses.push(res.statusCode ?? 0);
    resolve(res.statusCode ?? 0);
    req.destroy();
  });
  req.on('error', () => resolve(0));
  req.flushHeaders();
});
// Demasiado grande sin decirlo (por trozos): se corta al pasar del límite y no queda nada.
const chunked = await new Promise<number>((resolve) => {
  const req = request(url('c'.repeat(64)), { method: 'PUT', headers: { Authorization: auth, 'Transfer-Encoding': 'chunked' } });
  req.on('response', (res) => resolve(res.statusCode ?? 0));
  req.on('error', () => resolve(0));
  const piece = Buffer.alloc(256 * 1024, 2);
  let sent = 0;
  const pump = () => {
    while (sent < 12 && req.write(piece)) sent++;
    if (sent < 12) req.once('drain', () => (sent++, pump()));
    else req.end();
  };
  pump();
});
const weird = await Promise.all(
  [
    `${base}/git/m.git/info/lfs/objects/..%2f..%2fHEAD`,
    `${base}/git/m.git/info/lfs/objects/${'a'.repeat(63)}`,
    `${base}/git/../m.git/info/lfs/objects/batch`,
    `${base}/git/M.git/info/lfs/objects/batch`,
    `${base}/git/m.git/info/lfs/../../config`,
    `${base}/git/m.git/info/lfs/locks`,
  ].map(async (u) => {
    const r = await fetch(u, { headers: { Authorization: auth } });
    statuses.push(r.status);
    return r.status;
  }),
);
// 0: el servidor cortó la conexión sin leer todo el cuerpo (lo hace con los cuerpos que pasan del límite).
const batch = async (body: string) => {
  const r = await fetch(`${base}/git/m.git/info/lfs/objects/batch`, {
    method: 'POST',
    headers: { Authorization: auth, 'Content-Type': 'application/vnd.git-lfs+json' },
    body,
  }).catch(() => null);
  if (!r) return 0;
  statuses.push(r.status);
  return r.status;
};
const batches = [
  await batch(JSON.stringify({ operation: 'upload', objects: Array.from({ length: 1001 }, (_, i) => ({ oid: i.toString(16).padStart(64, '0'), size: 1 })) })),
  await batch('{"operation":"upload","objects":' + '['.repeat(100_000) + ']'.repeat(100_000) + '}'),
  await batch(JSON.stringify({ operation: 'upload', objects: [{ oid: { toString: 1 }, size: '1' }, null, 5] })),
  await batch(JSON.stringify({ operation: 'download', transfers: ['ssh'], objects: [] })),
  // El último: el servidor corta la conexión al pasar del límite.
  await batch('x'.repeat(2 * 1024 * 1024)),
];
await new Promise((r) => setTimeout(r, 300));

// Invariantes sobre el disco.
const objects: string[] = [];
const walk = (dir: string) => {
  for (const e of existsSync(dir) ? readdirSync(dir) : []) {
    const p = path.join(dir, e);
    if (statSync(p).isDirectory()) walk(p);
    else objects.push(p);
  }
};
walk(path.join(repo, 'lfs', 'objects'));
const corrupt = objects.filter((p) => oidOf(readFileSync(p)) !== path.basename(p)).length;
const leftovers = existsSync(path.join(repo, 'lfs', 'tmp')) ? readdirSync(path.join(repo, 'lfs', 'tmp')).length : 0;
const errors5xx = statuses.filter((s) => s >= 500).length;

console.log(`mismo objeto x20 + 10 descargas: ${[...new Set(same)].sort().join('/')} (descargas incompletas: ${same.filter((s) => s === -1).length})`);
console.log(`contenido falso: ${fake}; demasiado grande: ${tooBig}; por trozos: ${chunked}; rutas raras: ${weird.join(',')}; lotes: ${batches.join(',')}`);
console.log(`objetos en disco: ${objects.length} (corruptos ${corrupt}); temporales de subidas cortadas: ${leftovers}; 5xx: ${errors5xx}; errores internos: ${internal.length}`);
const ok = corrupt === 0 && leftovers === 0 && errors5xx === 0 && internal.length === 0 && !same.includes(-1) && batches.join(',') === '422,200,200,422,413' && fake === 422 && tooBig === 413 && chunked === 413 && objects.length === 1;
console.log(ok ? 'OK' : 'FALLO');

server.close();
server.closeAllConnections?.();
await rm(tmp, { recursive: true, force: true }).catch(() => undefined);
process.exit(0);
