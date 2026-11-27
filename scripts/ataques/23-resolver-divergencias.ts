// Resolver divergencias bajo ataque: resoluciones simultáneas, push a Minigit y a la plataforma durante la
// resolución, confirmaciones viejas y entradas raras. Invariante: ningún commit aceptado se pierde sin que la
// confirmación lo incluyera, y nunca hay dos resoluciones de la misma divergencia.
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const root = new URL('../../', import.meta.url).href;
const { createMinigit } = await import(root + 'src/bootstrap.ts');
const { loadConfig } = await import(root + 'src/infrastructure/config/config.ts');
const { loadSecrets } = await import(root + 'src/infrastructure/config/secrets.ts');
const { runGit } = await import(root + 'src/infrastructure/out/git/run-git.ts');
const { LocalConnector } = await import(root + 'test/support/local-connector.ts');

const ROUNDS = Number(process.env['ROUNDS'] ?? 6);
const tmp = await mkdtemp(path.join(tmpdir(), 'mg-r23-'));
const cfg = path.join(tmp, 'gitconfig');
await writeFile(cfg, '[user]\n\tname = x\n\temail = x@x\n');
Object.assign(process.env, { GIT_CONFIG_GLOBAL: cfg, GIT_CONFIG_NOSYSTEM: '1' });
console.warn = () => undefined;
console.error = () => undefined;
const g = (cwd: string, ...a: string[]) => runGit(a, { cwd });
const port = 4993;
const base = `http://127.0.0.1:${port}`;
const config = loadConfig({ MINIGIT_PORT: String(port), MINIGIT_DATA_DIR: 'data' }, tmp);
const secrets = await loadSecrets(config);
const { server } = createMinigit({ config, secrets, gitProtocols: ['file'], connectors: [new LocalConnector('uno', 'Uno'), new LocalConnector('dos', 'Dos')] });
await new Promise<void>((r) => server.listen(port, '127.0.0.1', r));
const call = async (method: string, p: string, body?: unknown) => {
  const res = await fetch(`${base}${p}`, {
    method,
    headers: { Authorization: `Bearer ${secrets.apiToken}`, 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }),
  });
  return { status: res.status, body: (await res.json().catch(() => null)) as any };
};
const remotes: Record<string, string> = {};
for (const p of ['uno', 'dos']) {
  remotes[p] = path.join(tmp, 'r', `${p}.git`);
  await g(tmp, 'init', '-q', '--bare', '--initial-branch=main', remotes[p]!);
}
await call('POST', '/api/mirrors', { name: 'm', targets: ['uno', 'dos'].map((p) => ({ platform: p, remote: remotes[p] })) });
const bare = path.join(tmp, 'data', 'repos', 'm.git');
const head = async (repo: string, branch: string) => (await g(repo, 'rev-parse', '--verify', '-q', `refs/heads/${branch}`)).stdout.trim();
const contains = async (repo: string, branch: string, sha: string) => (await g(repo, 'merge-base', '--is-ancestor', sha, `refs/heads/${branch}`)).code === 0;
const statusOf = async (branch: string) => (await call('GET', '/api/mirrors/m')).body.branches.find((b: { branch: string }) => b.branch === branch)?.status;
const until = async (check: () => Promise<boolean>) => {
  for (let i = 0; i < 150; i++) {
    if (await check()) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  return false;
};
let n = 0;
// Commit en un repositorio sin pasar por sus hooks (cambio hecho en la plataforma).
const commitInto = async (repo: string, branch: string, from: string, msg: string) => {
  const w = path.join(tmp, `w${n++}`);
  await g(tmp, 'clone', '-q', repo, w);
  await g(w, 'checkout', '-q', '-B', branch, from);
  await writeFile(path.join(w, `f${n}`), msg);
  await g(w, 'add', '.');
  await g(w, 'commit', '-q', '-m', msg);
  await g(repo, 'fetch', '-q', w, `+refs/heads/${branch}:refs/heads/${branch}`);
  return (await g(w, 'rev-parse', 'HEAD')).stdout.trim();
};
// Push a Minigit por su hook; devuelve el commit y si git lo aceptó.
const pushMinigit = async (branch: string, from: string, msg: string) => {
  const w = path.join(tmp, `w${n++}`);
  await g(tmp, 'clone', '-q', bare, w);
  await g(w, 'checkout', '-q', '-B', branch, from);
  await writeFile(path.join(w, `f${n}`), msg);
  await g(w, 'add', '.');
  await g(w, 'commit', '-q', '-m', msg);
  const r = await g(w, 'push', '-q', 'origin', `HEAD:refs/heads/${branch}`);
  return { sha: (await g(w, 'rev-parse', 'HEAD')).stdout.trim(), accepted: r.code === 0 };
};
const work = path.join(tmp, 'inicio');
await g(tmp, 'init', '-q', '--initial-branch=main', work);
await writeFile(path.join(work, 'a'), 'a');
await g(work, 'add', '.');
await g(work, 'commit', '-q', '-m', 'a');
await g(work, 'push', '-q', bare, 'main');
await until(async () => (await head(remotes['dos']!, 'main')) !== '');

const diverge = async (branch: string) => {
  const start = await commitInto(bare, branch, 'main', `inicio ${branch}`);
  await call('POST', '/api/mirrors/m/push', { branch, commit: start });
  const theirs = await commitInto(remotes['dos']!, branch, start, `suyo ${branch}`);
  const ours = await pushMinigit(branch, start, `nuestro ${branch}`);
  await until(async () => (await statusOf(branch)) === 'diverged');
  return { theirs, ours: ours.sha };
};

let doubleResolutions = 0;
let lost = 0;
let raceOutcomes: string[] = [];
let errors5xx = 0;
for (let i = 0; i < ROUNDS; i++) {
  const branch = `r${i}`;
  const d = await diverge(branch);
  const preview = (await call('POST', '/api/mirrors/m/resolution', { branch })).body;

  if (i % 3 === 0) {
    // Dos resoluciones a la vez con la misma confirmación: solo una puede ganar.
    const [a, b] = await Promise.all([
      call('POST', '/api/mirrors/m/resolve', { branch, keep: 'minigit', confirm: preview.confirm }),
      call('POST', '/api/mirrors/m/resolve', { branch, keep: 'dos', confirm: preview.confirm }),
    ]);
    if (a.status === 200 && b.status === 200) doubleResolutions += 1;
    raceOutcomes.push(`doble:${a.status}/${b.status}`);
  } else if (i % 3 === 1) {
    // Push a Minigit mientras se resuelve quedándose con la plataforma.
    const [r, p] = await Promise.all([
      call('POST', '/api/mirrors/m/resolve', { branch, keep: 'dos', confirm: preview.confirm }),
      pushMinigit(branch, d.ours, `usuario ${branch}`),
    ]);
    raceOutcomes.push(`push-minigit:${r.status}/${p.accepted ? 'aceptado' : 'rechazado'}`);
    await until(async () => (await statusOf(branch)) !== undefined);
    // Un push aceptado por Minigit no puede desaparecer de Minigit.
    if (p.accepted && !(await contains(bare, branch, p.sha))) lost += 1;
  } else {
    // Cambio en la plataforma mientras se resuelve quedándose con Minigit.
    const [r, sha] = await Promise.all([
      call('POST', '/api/mirrors/m/resolve', { branch, keep: 'minigit', confirm: preview.confirm }),
      commitInto(remotes['dos']!, branch, d.theirs, `plataforma ${branch}`),
    ]);
    raceOutcomes.push(`push-plataforma:${r.status}`);
    // El commit nuevo de la plataforma no estaba en la confirmación: no puede perderse.
    if (!(await contains(remotes['dos']!, branch, sha))) lost += 1;
  }
}

// Entradas raras.
const weird: [string, unknown][] = [
  ['keep __proto__', { branch: 'r0', keep: '__proto__', confirm: 'x' }],
  ['keep constructor', { branch: 'r0', keep: 'constructor', confirm: 'x' }],
  ['rama con ..', { branch: '../main', keep: 'minigit', confirm: 'x' }],
  ['confirm enorme', { branch: 'r0', keep: 'minigit', confirm: 'x'.repeat(500_000) }],
  ['campos no texto', { branch: ['r0'], keep: { a: 1 }, confirm: 5 }],
  ['espejo inexistente', null],
];
const weirdResults: string[] = [];
for (const [label, body] of weird) {
  const r = body === null ? await call('POST', '/api/mirrors/nada/resolve', { branch: 'main', keep: 'minigit', confirm: 'x' }) : await call('POST', '/api/mirrors/m/resolve', body);
  if (r.status >= 500) errors5xx += 1;
  weirdResults.push(`${label}=${r.status}`);
}

console.log(`carreras: ${raceOutcomes.join(', ')}`);
console.log(`resoluciones dobles: ${doubleResolutions}; commits aceptados perdidos: ${lost}`);
console.log(`entradas raras: ${weirdResults.join(', ')}; respuestas 5xx: ${errors5xx}`);
console.log(doubleResolutions === 0 && lost === 0 && errors5xx === 0 ? 'OK' : 'FALLO');

server.close();
server.closeAllConnections?.();
await rm(tmp, { recursive: true, force: true }).catch(() => undefined);
process.exit(0);
