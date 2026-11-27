// Puesta al día consultando las plataformas sin parar (cada 50 ms) mientras llegan push a Minigit por el
// hook y cambios hechos directamente en las plataformas, sin webhooks. Al final todo debe coincidir en
// Minigit y en las tres plataformas, sin divergencias falsas ni errores.
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const root = new URL('../../', import.meta.url).href;
const { createMinigit } = await import(root + 'src/bootstrap.ts');
const { loadConfig } = await import(root + 'src/infrastructure/config/config.ts');
const { loadSecrets } = await import(root + 'src/infrastructure/config/secrets.ts');
const { runGit } = await import(root + 'src/infrastructure/out/git/run-git.ts');
const { ReconcileScheduler } = await import(root + 'src/infrastructure/in/scheduler/reconcile-scheduler.ts');
const { LocalConnector } = await import(root + 'test/support/local-connector.ts');

const ROUNDS = Number(process.env['ROUNDS'] ?? 8);
const tmp = await mkdtemp(path.join(tmpdir(), 'mg-r22-'));
const cfg = path.join(tmp, 'gitconfig');
await writeFile(cfg, '[user]\n\tname = x\n\temail = x@x\n');
Object.assign(process.env, { GIT_CONFIG_GLOBAL: cfg, GIT_CONFIG_NOSYSTEM: '1' });
const warnings: string[] = [];
console.warn = (...a: unknown[]) => void warnings.push(a.join(' '));
console.error = (...a: unknown[]) => void warnings.push(a.join(' '));
const g = (cwd: string, ...a: string[]) => runGit(a, { cwd });
const port = 4992;
const config = loadConfig({ MINIGIT_PORT: String(port), MINIGIT_DATA_DIR: 'data' }, tmp);
const secrets = await loadSecrets(config);
const platforms = ['uno', 'dos', 'tres'];
const remotes: Record<string, string> = {};
for (const p of platforms) {
  remotes[p] = path.join(tmp, 'r', `${p}.git`);
  await g(tmp, 'init', '-q', '--bare', '--initial-branch=main', remotes[p]!);
}
const { app, server } = createMinigit({ config, secrets, gitProtocols: ['file'], connectors: platforms.map((p) => new LocalConnector(p, p)) });
await new Promise<void>((r) => server.listen(port, '127.0.0.1', r));
const m = await app.registerMirror.execute({ name: 'm', targets: platforms.map((p) => ({ platform: p, remote: remotes[p]! })) });
const bare = path.join(tmp, 'data', 'repos', 'm.git');

// Punto de partida replicado.
const w = path.join(tmp, 'w');
await g(tmp, 'init', '-q', '--initial-branch=main', w);
await writeFile(path.join(w, 'a'), 'a');
await g(w, 'add', '.');
await g(w, 'commit', '-q', '-m', 'a');
await g(w, 'push', '-q', m.mirror?.pushUrl ?? (m as { pushUrl: string }).pushUrl, 'main');

let rounds = 0;
let pulled = 0;
const reportErrors: string[] = [];
const scheduler = new ReconcileScheduler({
  reconcile: app.reconcile,
  intervalMs: 50,
  pollEveryMs: 1,
  onReport: (r: { pulled: number; errors: readonly string[] }) => {
    rounds += 1;
    pulled += r.pulled;
    reportErrors.push(...r.errors);
  },
  onError: (e: unknown) => reportErrors.push(String(e)),
});
scheduler.start();

// Un commit en un repositorio cualquiera sin pasar por sus hooks (como un push sin webhook).
let n = 0;
const commitInto = async (repo: string, branch: string) => {
  const work = path.join(tmp, `c${n++}`);
  await g(tmp, 'clone', '-q', repo, work);
  await g(work, 'checkout', '-q', '-B', branch);
  await writeFile(path.join(work, `f${n}`), String(n));
  await g(work, 'add', '.');
  await g(work, 'commit', '-q', '-m', `f${n}`);
  await g(repo, 'fetch', '-q', work, `+refs/heads/${branch}:refs/heads/${branch}`);
};
const pushUrl = path.join(tmp, 'data', 'repos', 'm.git');
const t0 = Date.now();
for (let i = 0; i < ROUNDS; i++) {
  await Promise.all([
    // Push a Minigit por el hook, en ramas propias.
    (async () => {
      await g(w, 'checkout', '-q', '-B', `minigit-${i}`, 'main');
      await writeFile(path.join(w, `m${i}`), String(i));
      await g(w, 'add', '.');
      await g(w, 'commit', '-q', '-m', `m${i}`);
      await g(w, 'push', '-q', pushUrl, `minigit-${i}`);
    })(),
    // Rama nueva hecha directamente en una plataforma.
    commitInto(remotes[platforms[i % 3]!]!, `plataforma-${i}`),
  ]);
}
// main avanza directamente en "dos", varias veces seguidas.
for (let i = 0; i < 3; i++) await commitInto(remotes['dos']!, 'main');

// Espera a que todo coincida (o a que pasen 60 s).
const refs = async (repo: string) =>
  new Map(
    (await g(repo, 'for-each-ref', '--format=%(refname:short) %(objectname)', 'refs/heads')).stdout
      .split(/\r?\n/)
      .filter(Boolean)
      .map((l: string) => l.split(' ') as [string, string]),
  );
const mismatches = async () => {
  const ours = await refs(bare);
  let bad = 0;
  for (const p of platforms) {
    const theirs = await refs(remotes[p]!);
    for (const [b, sha] of ours) if (theirs.get(b) !== sha) bad += 1;
    for (const b of theirs.keys()) if (!ours.has(b)) bad += 1;
  }
  return { bad, branches: ours.size };
};
let state = await mismatches();
while (state.bad > 0 && Date.now() - t0 < 60_000) {
  await new Promise((r) => setTimeout(r, 200));
  state = await mismatches();
}
await scheduler.stop();
const view = await app.getMirror.execute({ name: 'm' });
const diverged = view.branches.filter((b: { status: string }) => b.status === 'diverged').map((b: { branch: string }) => b.branch);
const notInSync = view.branches.filter((b: { status: string }) => b.status !== 'in_sync').map((b: { branch: string; status: string }) => `${b.branch}=${b.status}`);

console.log(`vueltas de la puesta al día: ${rounds}; cambios traídos: ${pulled} (esperados al menos ${ROUNDS + 1})`);
console.log(`ramas: ${state.branches} (esperadas ${2 * ROUNDS + 1}); distintas entre Minigit y las plataformas: ${state.bad}`);
console.log(`no sincronizadas: ${notInSync.length ? notInSync.join(', ') : 'ninguna'}; divergencias: ${diverged.length}`);
console.log(`errores de la puesta al día: ${reportErrors.length}; avisos en el registro: ${warnings.length}`);
for (const e of [...reportErrors, ...warnings].slice(0, 5)) console.log(`  ${e.slice(0, 200)}`);
console.log(state.bad === 0 && diverged.length === 0 && reportErrors.length === 0 ? 'OK' : 'FALLO');

server.close();
server.closeAllConnections?.();
await rm(tmp, { recursive: true, force: true }).catch(() => undefined);
process.exit(0);
