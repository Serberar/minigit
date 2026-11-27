import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';

const root = new URL('../../', import.meta.url).href;
const { createMinigit } = await import(root + 'src/bootstrap.ts');
const { loadConfig } = await import(root + 'src/infrastructure/config/config.ts');
const { loadSecrets } = await import(root + 'src/infrastructure/config/secrets.ts');
const { runGit } = await import(root + 'src/infrastructure/out/git/run-git.ts');

const tmp = await mkdtemp(path.join(tmpdir(), 'mg-r5-'));
const cfg = path.join(tmp, 'gitconfig');
await writeFile(cfg, '[user]\n\tname = x\n\temail = x@x\n');
Object.assign(process.env, { GIT_CONFIG_GLOBAL: cfg, GIT_CONFIG_NOSYSTEM: '1' });
console.warn = () => undefined;
console.error = () => undefined;
const g = (cwd: string, ...a: string[]) => runGit(a, { cwd });

// Conector de prueba que acepta rutas locales y direcciones http locales (la plataforma "lenta").
const connector = (id: string) => ({
  id, label: id, urlExample: '', configured: true, secrets: [],
  accepts: (r: string) => path.isAbsolute(r) || r.startsWith('http://127.0.0.1:'),
  authHeader: () => null,
});
const port = 4995;
const config = loadConfig({ MINIGIT_PORT: String(port), MINIGIT_DATA_DIR: 'data' }, tmp);
const secrets = await loadSecrets(config);
const { server } = createMinigit({ config, secrets, gitProtocols: ['file', 'http'], connectors: [connector('uno'), connector('dos')] });
await new Promise<void>((r) => server.listen(port, '127.0.0.1', r));
const base = `http://127.0.0.1:${port}`;
const api = async (method: string, p: string, body?: unknown, token = secrets.apiToken) => {
  const res = await fetch(base + p, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
  return `${res.status} ${(await res.text()).slice(0, 100)}`;
};
const bare = async (n: string) => { const p = path.join(tmp, 'r', `${n}.git`); await g(tmp, 'init', '-q', '--bare', '--initial-branch=main', p); return p; };

await api('POST', '/api/mirrors', { name: 'a', targets: [{ platform: 'uno', remote: await bare('a1') }, { platform: 'dos', remote: await bare('a2') }] });
// 2) Push a Minigit mientras una migración espera a un origen lento que al final falla.
{
  const slow = createServer((_req, res) => setTimeout(() => { res.writeHead(500); res.end(); }, 3000));
  await new Promise<void>((r) => slow.listen(0, '127.0.0.1', r));
  const slowUrl = `http://127.0.0.1:${(slow.address() as AddressInfo).port}/u/r.git`;
  await new Promise((r) => setTimeout(r, 16 * 60 * 1000 > 0 ? 0 : 0));
  // Nueva instancia de bloqueo: este caso usa otro espejo y el token correcto.
  console.log('   (creando espejo con origen lento)', await api('POST', '/api/mirrors', { name: 'b', targets: [{ platform: 'uno', remote: slowUrl }, { platform: 'dos', remote: await bare('b2') }] }));
  const migrating = api('POST', '/api/mirrors/b/migrate', { source: 'uno' });
  await new Promise((r) => setTimeout(r, 800));
  const w = path.join(tmp, 'w2');
  await g(tmp, 'init', '-q', '--initial-branch=main', w);
  await writeFile(path.join(w, 'g'), 'g');
  await g(w, 'add', '.');
  await g(w, 'commit', '-q', '-m', 'g');
  const sha = (await g(w, 'rev-parse', 'HEAD')).stdout.trim();
  const pushing = g(w, 'push', path.join(tmp, 'data', 'repos', 'b.git'), 'main');
  const [mig, push] = await Promise.all([migrating, pushing]);
  const after = (await g(path.join(tmp, 'data', 'repos', 'b.git'), 'cat-file', '-t', sha)).stdout.trim() || '(no existe)';
  console.log(`2) migración -> ${mig}`);
  console.log(`   push concurrente -> código ${push.code}; el commit en Minigit después: ${after}`);
  console.log(`   salida del hook: ${push.stderr.split(/\r?\n/).filter((l: string) => l.includes('Minigit')).join(' | ').slice(0, 200)}`);
  const repo = path.join(tmp, 'data', 'repos', 'b.git');
  const { existsSync } = await import('node:fs');
  console.log(`   ramas: ${(await g(repo, 'for-each-ref', '--format=%(refname)')).stdout.trim() || '(ninguna)'}; hook: ${existsSync(path.join(repo, 'hooks', 'post-receive'))}; config denyNonFastForwards: ${(await g(repo, 'config', 'receive.denyNonFastForwards')).stdout.trim() || '(falta)'}`);
  const fsck = await g(repo, 'fsck', '--no-progress');
  console.log(`   fsck: código ${fsck.code} ${fsck.stderr.slice(0, 120)}`);
  slow.close();
}
// 1) Te equivocas 10 veces con el token en la web: ¿se bloquea también el hook?
{
  for (let i = 0; i < 10; i++) await api('GET', '/api/mirrors', undefined, `equivocado-${i}`);
  const w = path.join(tmp, 'w1');
  await g(tmp, 'init', '-q', '--initial-branch=main', w);
  await writeFile(path.join(w, 'f'), 'f');
  await g(w, 'add', '.');
  await g(w, 'commit', '-q', '-m', 'f');
  const push = await g(w, 'push', path.join(tmp, 'data', 'repos', 'a.git'), 'main');
  const line = push.stderr.split('\n').find((l: string) => l.includes('Minigit') || l.includes('error')) ?? push.stderr.slice(0, 120);
  console.log(`1) tras 10 errores de token en la web, push a Minigit -> hook: ${line.trim()}`);
}

server.close();
server.closeAllConnections?.();
await rm(tmp, { recursive: true, force: true }).catch(() => undefined);
process.exit(0);
