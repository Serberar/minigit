// Ataques a los avisos de las plataformas (/webhooks/<espejo>/<plataforma>).
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const root = new URL('../../', import.meta.url).href;
const { createMinigit } = await import(root + 'src/bootstrap.ts');
const { loadConfig } = await import(root + 'src/infrastructure/config/config.ts');
const { loadSecrets } = await import(root + 'src/infrastructure/config/secrets.ts');
const { runGit } = await import(root + 'src/infrastructure/out/git/run-git.ts');
const { LocalConnector, signedWebhook } = await import(root + 'test/support/local-connector.ts');

const tmp = await mkdtemp(path.join(tmpdir(), 'mg-a20-'));
const cfg = path.join(tmp, 'gitconfig');
await writeFile(cfg, '[user]\n\tname = x\n\temail = x@x\n');
Object.assign(process.env, { GIT_CONFIG_GLOBAL: cfg, GIT_CONFIG_NOSYSTEM: '1' });
const internal: string[] = [];
console.error = (...a: unknown[]) => internal.push(String(a[1] ?? a[0]).split('\n')[0]!.slice(0, 160));
const warnings: string[] = [];
console.warn = (...a: unknown[]) => warnings.push(String(a[0]).slice(0, 160));
const g = (cwd: string, ...a: string[]) => runGit(a, { cwd });

const port = 4969;
const base = `http://127.0.0.1:${port}`;
const config = loadConfig({ MINIGIT_PORT: String(port), MINIGIT_DATA_DIR: 'data' }, tmp);
const secrets = await loadSecrets(config);
const { server } = createMinigit({ config, secrets, gitProtocols: ['file'], connectors: [new LocalConnector('uno', 'Uno'), new LocalConnector('dos', 'Dos')] });
await new Promise<void>((r) => server.listen(port, '127.0.0.1', r));
const auth = { Authorization: `Bearer ${secrets.apiToken}` };
const remotes: Record<string, string> = {};
for (const p of ['uno', 'dos']) {
  remotes[p] = path.join(tmp, 'r', `${p}.git`);
  await g(tmp, 'init', '-q', '--bare', '--initial-branch=main', remotes[p]!);
}
await fetch(`${base}/api/mirrors`, { method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'demo', targets: [{ platform: 'uno', remote: remotes['uno'] }, { platform: 'dos', remote: remotes['dos'] }] }) });
const hooks = (await (await fetch(`${base}/api/mirrors/demo/webhooks`, { headers: auth })).json()) as { platform: string; secret: string }[];
const secretOf = (p: string) => hooks.find((h) => h.platform === p)!.secret;
const notify = (platform: string, payload: unknown, secret = secretOf(platform)) => {
  const { headers, body } = signedWebhook(secret, payload);
  return fetch(`${base}/webhooks/demo/${platform}`, { method: 'POST', headers, body });
};

// Contenido inicial en la plataforma "uno", con 30 ramas.
const work = path.join(tmp, 'w');
await g(tmp, 'clone', '-q', remotes['uno']!, work);
await g(work, 'checkout', '-q', '-b', 'main');
await writeFile(path.join(work, 'a'), 'a');
await g(work, 'add', '.');
await g(work, 'commit', '-q', '-m', 'a');
const heads: Record<string, string> = {};
for (let i = 0; i < 30; i++) {
  await g(work, 'checkout', '-q', '-B', `r${i}`, 'main');
  await writeFile(path.join(work, `f${i}`), String(i));
  await g(work, 'add', '.');
  await g(work, 'commit', '-q', '-m', `r${i}`);
  heads[`r${i}`] = (await g(work, 'rev-parse', 'HEAD')).stdout.trim();
}
await g(work, 'push', '-q', 'origin', '--all');

// 1) Firmas falsas seguidas.
{
  const statuses = new Map<number, number>();
  for (let i = 0; i < 15; i++) {
    const r = await notify('uno', { ref: 'refs/heads/main', after: 'f'.repeat(40) }, `falso-${i}`);
    statuses.set(r.status, (statuses.get(r.status) ?? 0) + 1);
  }
  console.log(`1) 15 firmas falsas -> ${JSON.stringify(Object.fromEntries(statuses))}`);
}

// 2) Cuerpo enorme.
{
  const big = 'x'.repeat(30 * 1024 * 1024);
  const r = await fetch(`${base}/webhooks/demo/dos`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: big }).then((x) => x.status).catch((e) => `excepción ${e.message}`);
  console.log(`2) aviso de 30 MB -> ${r}`);
}

// 3) 30 avisos válidos a la vez (uno por rama) y el mismo aviso repetido 20 veces.
{
  const t0 = Date.now();
  const statuses = await Promise.all(Object.entries(heads).map(([b, sha]) => notify('dos', { ref: `refs/heads/${b}`, after: sha }).then((r) => r.status)));
  const ref = await g(remotes['uno']!, 'rev-parse', 'refs/heads/r0');
  void ref;
  // "dos" no tiene las ramas: los avisos dicen que están en "dos", así que hay que traerlas de "uno"... no: se
  // prueba con avisos de "uno", que es donde están.
  const real = await Promise.all(Object.entries(heads).map(([b, sha]) => notify('uno', { ref: `refs/heads/${b}`, after: sha }).then((r) => r.status)));
  const again = await Promise.all(Array.from({ length: 20 }, () => notify('uno', { ref: 'refs/heads/r0', after: heads['r0'] }).then((r) => r.status)));
  let done = 0;
  for (let i = 0; i < 200 && done < 30; i++) {
    await new Promise((r) => setTimeout(r, 200));
    const view = (await (await fetch(`${base}/api/mirrors/demo`, { headers: auth })).json()) as { branches: { branch: string; status: string; base: string }[] };
    done = view.branches.filter((b) => b.status === 'in_sync' && heads[b.branch] === b.base).length;
  }
  let wrong = 0;
  for (const [b, sha] of Object.entries(heads)) if ((await g(remotes['dos']!, 'rev-parse', '--verify', '-q', `refs/heads/${b}`)).stdout.trim() !== sha) wrong++;
  console.log(`3) avisos de ramas que no están en esa plataforma -> ${[...new Set(statuses)]}; 30 avisos reales -> ${[...new Set(real)]}; repetidos -> ${[...new Set(again)]}`);
  console.log(`   ${done}/30 ramas sincronizadas, ${wrong} distintas en "dos", ${Date.now() - t0} ms`);
}

// 4) Rutas y métodos raros.
{
  const r: string[] = [];
  for (const [m, p] of [['POST', '/webhooks/demo'], ['POST', '/webhooks/demo/uno/x'], ['POST', '/webhooks/demo/tres'], ['POST', '/webhooks/..%2fdemo/uno'], ['GET', '/webhooks/demo/uno']] as const) {
    r.push(`${m} ${p}=${(await fetch(base + p, { method: m, headers: { 'Content-Type': 'application/json' }, ...(m === 'POST' ? { body: '{}' } : {}) })).status}`);
  }
  console.log(`4) ${r.join(', ')}`);
}

console.log(`errores internos: ${internal.length}`, internal.slice(0, 3));
console.log(`incidencias avisadas: ${warnings.filter((w) => w.includes('No se pudo')).length}`, warnings.filter((w) => w.includes('No se pudo')).slice(0, 2));
server.close();
server.closeAllConnections?.();
await rm(tmp, { recursive: true, force: true }).catch(() => undefined);
process.exit(0);
