// Borrar ramas y etiquetas bajo ataque: borrados simultáneos, push a Minigit y a la plataforma durante el
// borrado, la rama por defecto, nombres raros. Invariantes: ningún commit aceptado después de la vista previa
// se pierde, la rama por defecto nunca se borra, y nada borrado vuelve a aparecer.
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
const tmp = await mkdtemp(path.join(tmpdir(), 'mg-r24-'));
const cfg = path.join(tmp, 'gitconfig');
await writeFile(cfg, '[user]\n\tname = x\n\temail = x@x\n');
Object.assign(process.env, { GIT_CONFIG_GLOBAL: cfg, GIT_CONFIG_NOSYSTEM: '1' });
console.warn = () => undefined;
console.error = () => undefined;
const g = (cwd: string, ...a: string[]) => runGit(a, { cwd });
const port = 4994;
const base = `http://127.0.0.1:${port}`;
const config = loadConfig({ MINIGIT_PORT: String(port), MINIGIT_DATA_DIR: 'data' }, tmp);
const secrets = await loadSecrets(config);
const { app, server } = createMinigit({ config, secrets, gitProtocols: ['file'], connectors: [new LocalConnector('uno', 'Uno'), new LocalConnector('dos', 'Dos')] });
await new Promise<void>((r) => server.listen(port, '127.0.0.1', r));
const call = async (p: string, body: unknown) => {
  const res = await fetch(`${base}${p}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${secrets.apiToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json().catch(() => null)) as any };
};
const remotes: Record<string, string> = {};
for (const p of ['uno', 'dos']) {
  remotes[p] = path.join(tmp, 'r', `${p}.git`);
  await g(tmp, 'init', '-q', '--bare', '--initial-branch=main', remotes[p]!);
}
await call('/api/mirrors', { name: 'm', targets: ['uno', 'dos'].map((p) => ({ platform: p, remote: remotes[p] })) });
const bare = path.join(tmp, 'data', 'repos', 'm.git');
const ref = async (repo: string, name: string) => (await g(repo, 'rev-parse', '--verify', '-q', name)).stdout.trim();
const until = async (check: () => Promise<boolean>) => {
  for (let i = 0; i < 150; i++) {
    if (await check()) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  return false;
};
const work = path.join(tmp, 'w');
await g(tmp, 'init', '-q', '--initial-branch=main', work);
await writeFile(path.join(work, 'a'), 'a');
await g(work, 'add', '.');
await g(work, 'commit', '-q', '-m', 'a');
await g(work, 'push', '-q', bare, 'main');
await until(async () => (await ref(remotes['dos']!, 'refs/heads/main')) !== '');

let n = 0;
// Commit nuevo en una rama de un repositorio; devuelve el commit y si se aceptó.
const commitTo = async (repo: string, branch: string, viaPush: boolean) => {
  const w = path.join(tmp, `c${n++}`);
  await g(tmp, 'clone', '-q', repo, w);
  await g(w, 'checkout', '-q', '-B', branch, `origin/${branch}`);
  await writeFile(path.join(w, `f${n}`), String(n));
  await g(w, 'add', '.');
  await g(w, 'commit', '-q', '-m', `f${n}`);
  const r = viaPush ? await g(w, 'push', '-q', 'origin', branch) : await g(repo, 'fetch', '-q', w, `refs/heads/${branch}:refs/heads/${branch}`);
  return { sha: (await g(w, 'rev-parse', 'HEAD')).stdout.trim(), accepted: r.code === 0 };
};
const contains = async (repo: string, branch: string, sha: string) => (await g(repo, 'merge-base', '--is-ancestor', sha, `refs/heads/${branch}`)).code === 0;

let lost = 0;
let double = 0;
let resurrected = 0;
const races: string[] = [];
for (let i = 0; i < ROUNDS; i++) {
  const branch = `b${i}`;
  await g(work, 'push', '-q', bare, `main:${branch}`);
  await until(async () => (await ref(remotes['dos']!, `refs/heads/${branch}`)) !== '');
  const preview = (await call('/api/mirrors/m/delete-preview', { kind: 'branch', name: branch })).body;
  const del = () => call('/api/mirrors/m/delete-ref', { kind: 'branch', name: branch, confirm: preview.confirm });
  if (i % 3 === 0) {
    const [a, b] = await Promise.all([del(), del()]);
    const both = a.body?.deleted && b.body?.deleted;
    if (both) double += 1;
    races.push(`doble:${a.status}/${b.status}`);
  } else if (i % 3 === 1) {
    const [r, c] = await Promise.all([del(), commitTo(bare, branch, true)]);
    races.push(`push-minigit:${r.status}${r.body?.deleted ? '/borrada' : ''}/${c.accepted ? 'aceptado' : 'rechazado'}`);
    // Un push aceptado por Minigit tiene que seguir en su rama (si llegó después del borrado, la vuelve a crear).
    if (c.accepted && !(await contains(bare, branch, c.sha))) lost += 1;
  } else {
    const [r, c] = await Promise.all([del(), commitTo(remotes['dos']!, branch, false)]);
    races.push(`push-plataforma:${r.status}${r.body?.deleted ? '/borrada' : ''}`);
    // Lo nuevo de la plataforma no estaba en la vista previa: no puede perderse.
    if (c.accepted && !(await contains(remotes['dos']!, branch, c.sha))) lost += 1;
  }
  // Una vuelta de puesta al día consultando las plataformas: lo borrado en todas partes no vuelve.
  await app.reconcile.execute({ pollPlatforms: true });
  const everywhere = [bare, remotes['uno']!, remotes['dos']!];
  const present = await Promise.all(everywhere.map((r) => ref(r, `refs/heads/${branch}`).then((x) => x !== '')));
  // Sin escrituras a la vez, lo borrado no puede volver a aparecer en ningún sitio.
  if (i % 3 === 0 && present.some(Boolean)) resurrected += 1;
}

// La rama por defecto y entradas raras.
const weird: [string, unknown][] = [
  ['rama por defecto', { kind: 'branch', name: 'main' }],
  ['tipo raro', { kind: 'commit', name: 'main' }],
  ['nombre con ..', { kind: 'tag', name: 'a..b' }],
  ['nombre ref completo', { kind: 'branch', name: 'refs/heads/main' }],
  ['nombre vacío', { kind: 'tag', name: '' }],
  ['__proto__', { kind: 'tag', name: '__proto__' }],
];
const weirdResults: string[] = [];
let errors5xx = 0;
for (const [label, body] of weird) {
  const r = await call('/api/mirrors/m/delete-preview', body);
  if (r.status >= 500) errors5xx += 1;
  weirdResults.push(`${label}=${r.status}`);
}
const mainAlive = (await ref(bare, 'refs/heads/main')) !== '' && (await ref(remotes['uno']!, 'refs/heads/main')) !== '';

console.log(`carreras: ${races.join(', ')}`);
console.log(`borrados dobles: ${double}; commits perdidos: ${lost}; ramas resucitadas: ${resurrected}; main intacta: ${mainAlive}`);
console.log(`entradas raras: ${weirdResults.join(', ')}; respuestas 5xx: ${errors5xx}`);
console.log(double === 0 && lost === 0 && resurrected === 0 && mainAlive && errors5xx === 0 ? 'OK' : 'FALLO');

server.close();
server.closeAllConnections?.();
await rm(tmp, { recursive: true, force: true }).catch(() => undefined);
process.exit(0);
