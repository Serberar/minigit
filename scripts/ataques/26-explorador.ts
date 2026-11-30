// Ataques al explorador del repositorio: salir del repositorio por la ruta, ramas que parecen opciones de git,
// un enlace simbólico del repositorio que apunta a los secretos de Minigit, descargas cortadas a mitad,
// diferencias enormes y muchas peticiones a la vez. Invariantes: ninguna respuesta lleva un secreto, ningún
// error 5xx, no quedan procesos git colgados y el servidor sigue respondiendo.
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';

const root = new URL('../../', import.meta.url).href;
const { createMinigit } = await import(root + 'src/bootstrap.ts');
const { loadConfig } = await import(root + 'src/infrastructure/config/config.ts');
const { loadSecrets } = await import(root + 'src/infrastructure/config/secrets.ts');
const { createLogger } = await import(root + 'src/infrastructure/config/logger.ts');
const { runGit } = await import(root + 'src/infrastructure/out/git/run-git.ts');
const { LocalConnector } = await import(root + 'test/support/local-connector.ts');

const tmp = await mkdtemp(path.join(tmpdir(), 'mg-r26-'));
await writeFile(path.join(tmp, 'gitconfig'), '[user]\n\tname = x\n\temail = x@x\n[core]\n\tsymlinks = true\n');
Object.assign(process.env, { GIT_CONFIG_GLOBAL: path.join(tmp, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1' });
const internal: string[] = [];
const port = 4996;
const base = `http://127.0.0.1:${port}`;
const config = loadConfig({ MINIGIT_PORT: String(port), MINIGIT_DATA_DIR: 'data' }, tmp);
const secrets = await loadSecrets(config);
const { server, close } = createMinigit({
  config,
  secrets,
  gitProtocols: ['file'],
  logger: createLogger({ format: 'text', level: 'error', write: (l: string) => void internal.push(l) }),
  connectors: [new LocalConnector('uno', 'Uno'), new LocalConnector('dos', 'Dos')],
});
await new Promise<void>((r) => server.listen(port, '127.0.0.1', r));
const g = (cwd: string, ...a: string[]) => runGit(a, { cwd });
for (const p of ['uno', 'dos']) await g(tmp, 'init', '-q', '--bare', path.join(tmp, 'r', `${p}.git`));
await fetch(`${base}/api/mirrors`, {
  method: 'POST',
  headers: { Authorization: `Bearer ${secrets.apiToken}`, 'Content-Type': 'application/json' },
  body: JSON.stringify({ name: 'm', targets: ['uno', 'dos'].map((p) => ({ platform: p, remote: path.join(tmp, 'r', `${p}.git`) })) }),
});

// Repositorio con un archivo grande, un commit de diferencias enormes y un enlace simbólico a los secretos.
const w = path.join(tmp, 'w');
await g(tmp, 'init', '-q', '--initial-branch=main', w);
await writeFile(path.join(w, 'grande.bin'), Buffer.alloc(8 * 1024 * 1024, 7));
await writeFile(path.join(w, 'enorme.txt'), Array.from({ length: 120_000 }, (_, i) => `línea ${i}`).join('\n'));
let symlinkMade = true;
try {
  await symlink(path.join(tmp, 'data', 'secrets', 'api-token'), path.join(w, 'secreto'));
} catch {
  // En Windows sin permiso para enlaces simbólicos: se crea a mano en el índice de git.
  symlinkMade = false;
}
await g(w, 'add', '.');
if (!symlinkMade) {
  const blob = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: w, input: '../data/secrets/api-token' }).toString().trim();
  await g(w, 'update-index', '--add', '--cacheinfo', `120000,${blob},secreto`);
}
await g(w, 'commit', '-q', '-m', 'datos');
await g(w, 'push', '-q', path.join(tmp, 'data', 'repos', 'm.git'), 'main');

const statuses: number[] = [];
const bodies: string[] = [];
const get = async (p: string) => {
  const res = await fetch(`${base}/api/mirrors/m/${p}`, { headers: { Authorization: `Bearer ${secrets.apiToken}` } }).catch(() => null);
  if (!res) return 0;
  statuses.push(res.status);
  const text = await res.text();
  bodies.push(text);
  return res.status;
};

// 1. Rutas que intentan salir del repositorio.
const paths = ['..', '../data/secrets/api-token', '..%2f..%2fdata', '%2e%2e/x', 'a/../../x', '/etc/passwd', 'C:/Windows/win.ini', 'C:\\Windows\\win.ini', ':HEAD', 'HEAD:../x', 'x%00y', 'x'.repeat(5000), './grande.bin', 'secreto/..'];
const traversal: number[] = [];
for (const p of paths) {
  for (const action of ['tree', 'file', 'raw']) traversal.push(await get(`${action}?path=${encodeURIComponent(p)}`));
}
// 2. Ramas y commits que parecen opciones o expresiones de git.
const refs = ['--output=/tmp/x', '-n1', 'HEAD~1', 'main:secreto', '@{-1}', 'refs/heads/../x', 'main^{tree}', '$(id)', 'main;ls'];
const injection: number[] = [];
for (const r of refs) {
  injection.push(await get(`log?ref=${encodeURIComponent(r)}`));
  injection.push(await get(`commit?sha=${encodeURIComponent(r)}`));
}
// 3. El enlace simbólico: se ve su destino (un texto), nunca el contenido del archivo al que apunta.
await get('file?path=secreto');
await get('raw?path=secreto');
const symlinkView = bodies.at(-2) ?? '';
// 4. Diferencias enormes y paginación con valores absurdos.
const t0 = Date.now();
await get(`commit?sha=${(await g(w, 'rev-parse', 'HEAD')).stdout.trim()}`);
const commitMs = Date.now() - t0;
const huge = JSON.parse(bodies.at(-1) ?? '{}');
for (const skip of ['-1', 'NaN', '1e309', '99999999999', 'abc']) await get(`log?skip=${skip}`);

// 5. Descargas cortadas a mitad: no deben quedar procesos git.
const gitProcesses = () => {
  try {
    if (process.platform === 'win32') return (execFileSync('tasklist', ['/FI', 'IMAGENAME eq git.exe', '/NH']).toString().match(/git\.exe/gi) ?? []).length;
    return Number(execFileSync('sh', ['-c', 'pgrep -c -x git || true']).toString().trim()) || 0;
  } catch {
    return 0;
  }
};
const before = gitProcesses();
await Promise.all(
  Array.from(
    { length: 30 },
    () =>
      new Promise<void>((resolve) => {
        const req = request(`${base}/api/mirrors/m/raw?path=grande.bin`, { headers: { Authorization: `Bearer ${secrets.apiToken}` } }, (res) => {
          res.once('data', () => {
            req.destroy();
            resolve();
          });
        });
        req.on('error', () => resolve());
        req.end();
      }),
  ),
);
await new Promise((r) => setTimeout(r, 3000));
const after = gitProcesses();

// 6. Muchas peticiones a la vez.
const many = await Promise.all(Array.from({ length: 60 }, (_, i) => get(['tree', 'log', 'refs', 'file?path=enorme.txt'][i % 4]!)));
const alive = (await fetch(`${base}/healthz`)).status;

const leaked = bodies.some((b) => b.includes(secrets.apiToken) || b.includes(secrets.hookToken));
const errors5xx = statuses.filter((s) => s >= 500).length;
console.log(`rutas para salir del repositorio: ${[...new Set(traversal)].sort().join('/')} (ninguna 200: ${!traversal.includes(200)})`);
console.log(`ramas y commits con forma de opción: ${[...new Set(injection)].sort().join('/')}`);
console.log(`enlace simbólico: ${symlinkMade ? 'real' : 'en el índice'}; se ve su destino: ${symlinkView.includes('api-token')}`);
console.log(`commit de ${huge.files?.[0]?.additions ?? '?'} líneas: ${commitMs} ms, cortado: ${huge.truncated}`);
console.log(`procesos git antes/después de 30 descargas cortadas: ${before}/${after}; /healthz: ${alive}; 60 a la vez: ${[...new Set(many)].join('/')}`);
console.log(`secretos en alguna respuesta: ${leaked}; respuestas 5xx: ${errors5xx}; errores internos: ${internal.length}`);
for (const e of internal.slice(0, 3)) console.log(`  ${e.slice(0, 200)}`);
const ok = !leaked && errors5xx === 0 && internal.length === 0 && !traversal.includes(200) && !injection.includes(200) && after <= before + 2 && alive === 200;
console.log(ok ? 'OK' : 'FALLO');

server.close();
close();
await rm(tmp, { recursive: true, force: true }).catch(() => undefined);
process.exit(0);
