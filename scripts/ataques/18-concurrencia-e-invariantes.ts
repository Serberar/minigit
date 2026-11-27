// Concurrencia: 8 trabajadores con operaciones mezcladas y push reales a Minigit. Al final se comprueba que
// el estado que muestra Minigit es la verdad: toda rama "sincronizada" y al día está igual en todas las plataformas.
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { Agent, request } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';

const root = new URL('../../', import.meta.url).href;
const { createMinigit } = await import(root + 'src/bootstrap.ts');
const { loadConfig } = await import(root + 'src/infrastructure/config/config.ts');
const { loadSecrets } = await import(root + 'src/infrastructure/config/secrets.ts');
const { runGit } = await import(root + 'src/infrastructure/out/git/run-git.ts');
const { LocalConnector } = await import(root + 'test/support/local-connector.ts');

const tmp = await mkdtemp(path.join(tmpdir(), 'mg-chaos-'));
const cfg = path.join(tmp, 'gitconfig');
await writeFile(cfg, '[user]\n\tname = x\n\temail = x@x\n');
Object.assign(process.env, { GIT_CONFIG_GLOBAL: cfg, GIT_CONFIG_NOSYSTEM: '1' });
const internal: string[] = [];
console.error = (...a: unknown[]) => internal.push(String(a[1] ?? a[0]).split('\n')[0]!.slice(0, 200));
console.warn = () => undefined;
const g = (cwd: string, ...a: string[]) => runGit(a, { cwd });

const port = 4977;
const config = loadConfig({ MINIGIT_PORT: String(port), MINIGIT_DATA_DIR: 'data' }, tmp);
const secrets = await loadSecrets(config);
const { server } = createMinigit({ config, secrets, gitProtocols: ['file'], connectors: [new LocalConnector('github', 'GitHub'), new LocalConnector('gitlab', 'GitLab'), new LocalConnector('forgejo', 'Forgejo')] });
await new Promise<void>((r) => server.listen(port, '127.0.0.1', r));
const agent = new Agent({ keepAlive: true, maxSockets: 16 });
const api = (method: string, p: string, body?: unknown) =>
  new Promise<{ status: number; json: any }>((resolve, reject) => {
    const data = body === undefined ? undefined : JSON.stringify(body);
    const req = request(`http://127.0.0.1:${port}${p}`, { method, agent, headers: { Authorization: `Bearer ${secrets.apiToken}`, ...(data ? { 'Content-Type': 'application/json' } : {}) } }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (d) => (text += d));
      res.on('end', () => { let json: any = null; try { json = JSON.parse(text); } catch {} resolve({ status: res.statusCode ?? 0, json }); });
    });
    req.on('error', reject);
    req.setTimeout(120000, () => req.destroy(new Error(`sin respuesta: ${method} ${p}`)));
    req.end(data);
  });

let seed = Number(process.env.SEED ?? 1);
const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)]!;
const PLATFORMS = ['github', 'gitlab', 'forgejo'];
const MIRRORS = ['m0', 'm1', 'm2', 'm3'];
const BRANCHES = ['main', 'dev', 'feature/x'];

// Espejos con 3 plataformas; m3 empieza con contenido en su "github" para poder migrarlo.
const remotes: Record<string, Record<string, string>> = {};
for (const m of MIRRORS) {
  remotes[m] = {};
  for (const p of PLATFORMS) {
    const r = path.join(tmp, 'r', `${m}-${p}.git`);
    await g(tmp, 'init', '-q', '--bare', '--initial-branch=main', r);
    remotes[m]![p] = r;
  }
  await api('POST', '/api/mirrors', { name: m, targets: PLATFORMS.map((p) => ({ platform: p, remote: remotes[m]![p] })) });
}
const seedRepo = path.join(tmp, 'seed');
await g(tmp, 'init', '-q', '--initial-branch=main', seedRepo);
await writeFile(path.join(seedRepo, 'x'), 'x');
await g(seedRepo, 'add', '.');
await g(seedRepo, 'commit', '-q', '-m', 'x');
await g(seedRepo, 'push', '-q', remotes['m3']!['github']!, 'main');

// Un clon de trabajo por trabajador y espejo.
const pushReal = async (worker: number, m: string, branch: string) => {
  const w = path.join(tmp, 'w', `${worker}-${m}`);
  const repo = path.join(tmp, 'data', 'repos', `${m}.git`);
  const { existsSync } = await import('node:fs');
  if (!existsSync(path.join(w, '.git'))) {
    const clone = await g(tmp, 'clone', '-q', repo, w);
    if (clone.code !== 0) return clone;
  }
  await g(w, 'fetch', '-q', 'origin');
  const exists = (await g(w, 'rev-parse', '--verify', '-q', `origin/${branch}`)).code === 0;
  await g(w, 'checkout', '-q', '-B', branch, exists ? `origin/${branch}` : 'HEAD');
  await writeFile(path.join(w, `f${worker}`), String(rnd()));
  await g(w, 'add', '.');
  await g(w, 'commit', '-q', '--allow-empty', '-m', `w${worker}`);
  return g(w, 'push', '-q', 'origin', branch);
};

const statuses = new Map<string, number>();
const fivexx: string[] = [];
const ops = Number(process.env.OPS ?? 60);
await Promise.all(Array.from({ length: 8 }, async (_, worker) => {
  for (let i = 0; i < ops; i++) {
    const m = pick(MIRRORS);
    const op = pick(['push-real', 'push-real', 'push-real', 'sync', 'retry', 'tags', 'migrate', 'get', 'list', 'api-push']);
    let status = 0;
    try {
      if (op === 'push-real') status = (await pushReal(worker, m, pick(BRANCHES))).code === 0 ? 200 : 1;
      else if (op === 'sync') status = (await api('POST', `/api/mirrors/${m}/sync`)).status;
      else if (op === 'retry') status = (await api('POST', `/api/mirrors/${m}/retry`, { branch: pick(BRANCHES) })).status;
      else if (op === 'tags') status = (await api('POST', `/api/mirrors/${m}/tags`)).status;
      else if (op === 'migrate') status = (await api('POST', `/api/mirrors/${m}/migrate`, { source: pick(PLATFORMS) })).status;
      else if (op === 'get') status = (await api('GET', `/api/mirrors/${m}`)).status;
      else if (op === 'list') status = (await api('GET', '/api/mirrors')).status;
      else {
        const v = await api('GET', `/api/mirrors/${m}`);
        const b = v.json?.branches?.[0];
        status = b ? (await api('POST', `/api/mirrors/${m}/push`, { branch: b.branch, commit: b.head ?? b.base ?? '0' })).status : 0;
      }
    } catch (error) {
      fivexx.push(`${op} ${m}: ${(error as Error).message}`);
    }
    statuses.set(`${op}:${status}`, (statuses.get(`${op}:${status}`) ?? 0) + 1);
    if (status >= 500) fivexx.push(`${op} ${m} -> ${status}`);
  }
}));

// Al final: sincronizar todo y comprobar la invariante.
const lies: string[] = [];
for (const m of MIRRORS) {
  await api('POST', `/api/mirrors/${m}/sync`);
  const view = (await api('GET', `/api/mirrors/${m}`)).json;
  for (const b of view.branches) {
    if (b.status === 'pending' || b.status === 'diverged') {
      const heads = await Promise.all(PLATFORMS.map(async (p) => (await g(remotes[m]![p]!, 'rev-parse', '--verify', '-q', `refs/heads/${b.branch}`)).stdout.trim()));
      if (heads.every((h) => h === b.head)) lies.push(`${m}/${b.branch}: falsa alarma "${b.status}", todas las plataformas tienen ${b.head?.slice(0, 7)}`);
      continue;
    }
    if (b.status !== 'in_sync' || b.outdated) continue;
    for (const p of PLATFORMS) {
      const at = (await g(remotes[m]![p]!, 'rev-parse', '--verify', '-q', `refs/heads/${b.branch}`)).stdout.trim();
      if (at !== b.base) lies.push(`${m}/${b.branch}: Minigit dice ${b.base?.slice(0, 7)} pero ${p} tiene ${at.slice(0, 7) || '(nada)'}`);
    }
  }
}
const summary = [...statuses].sort().map(([k, v]) => `${k}=${v}`).join(' ');
console.log(`operaciones: ${summary}`);
console.log(`5xx o excepciones: ${fivexx.length}`, fivexx.slice(0, 5));
console.log(`errores internos: ${internal.length}`, [...new Set(internal)].slice(0, 4));
console.log(`estado falso ("sincronizado" sin estarlo): ${lies.length}`, lies.slice(0, 5));
const final = await Promise.all(MIRRORS.map(async (m) => (await api('GET', `/api/mirrors/${m}`)).json.branches.map((b: any) => `${m}/${b.branch}=${b.status}${b.outdated ? '*' : ''}`)));
console.log(`estado final: ${final.flat().join(', ')}`);
server.close();
server.closeAllConnections?.();
await rm(tmp, { recursive: true, force: true }).catch(() => undefined);
process.exit(0);
