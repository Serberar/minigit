// Tercera ronda: lógica de sincronización, estado y rendimiento.
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const root = new URL('../../', import.meta.url).href;
const { createMinigit } = await import(root + 'src/bootstrap.ts');
const { loadConfig } = await import(root + 'src/infrastructure/config/config.ts');
const { loadSecrets } = await import(root + 'src/infrastructure/config/secrets.ts');
const { runGit } = await import(root + 'src/infrastructure/out/git/run-git.ts');
const { LocalConnector } = await import(root + 'test/support/local-connector.ts');

const tmp = await mkdtemp(path.join(tmpdir(), 'mg-r3-'));
const cfg = path.join(tmp, 'gitconfig');
await writeFile(cfg, '[user]\n\tname = x\n\temail = x@x\n');
Object.assign(process.env, { GIT_CONFIG_GLOBAL: cfg, GIT_CONFIG_NOSYSTEM: '1' });
const g = (cwd: string, ...a: string[]) => runGit(a, { cwd });
const internal: string[] = [];
const notices: string[] = [];
console.error = (...a: unknown[]) => internal.push(String(a[1] ?? a[0]).split('\n')[0]!.slice(0, 160));
console.warn = (...a: unknown[]) => notices.push(String(a[0]));

const port = 4981;
const config = loadConfig({ MINIGIT_PORT: String(port), MINIGIT_DATA_DIR: 'data' }, tmp);
const secrets = await loadSecrets(config);
const { server } = createMinigit({ config, secrets, gitProtocols: ['file'], connectors: [new LocalConnector('github', 'GitHub'), new LocalConnector('gitlab', 'GitLab')] });
await new Promise<void>((r) => server.listen(port, '127.0.0.1', r));
const base = `http://127.0.0.1:${port}`;
const api = async (method: string, p: string, body?: unknown) => {
  const res = await fetch(base + p, { method, headers: { Authorization: `Bearer ${secrets.apiToken}`, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const text = await res.text();
  return { status: res.status, text, json: (() => { try { return JSON.parse(text); } catch { return null; } })() };
};
const hook = async (mirror: string, lines: string) => (await fetch(`${base}/api/mirrors/${mirror}/receive`, { method: 'POST', headers: { Authorization: `Bearer ${secrets.hookToken}` }, body: lines })).text();
const remote = async (n: string) => { const p = path.join(tmp, 'r', `${n}.git`); await g(tmp, 'init', '-q', '--bare', '--initial-branch=main', p); return p; };
const head = async (repo: string, ref: string) => (await g(repo, 'rev-parse', '--verify', '-q', ref)).stdout.trim() || '(no existe)';
const commit = async (w: string, f: string) => { await writeFile(path.join(w, f), f + Math.random()); await g(w, 'add', '.'); await g(w, 'commit', '-q', '-m', f); return (await g(w, 'rev-parse', 'HEAD')).stdout.trim(); };

const remotes = { github: await remote('gh'), gitlab: await remote('gl') };
const m = (await api('POST', '/api/mirrors', { name: 'm', targets: [{ platform: 'github', remote: remotes.github }, { platform: 'gitlab', remote: remotes.gitlab }] })).json;
const local = path.join(tmp, 'data', 'repos', 'm.git');
const w = path.join(tmp, 'w');
await g(tmp, 'init', '-q', '--initial-branch=main', w);
const A = await commit(w, 'a');
await g(w, 'push', '-q', m.pushUrl, 'main');
const B = await commit(w, 'b');
await g(w, 'push', '-q', m.pushUrl, 'main');

// 1) Avisos desordenados: el aviso de A llega después del de B (dos push casi a la vez, un hook más lento).
{
  const late = await hook('m', `${'0'.repeat(40)} ${A} refs/heads/main\n`);
  const state = (await api('GET', '/api/mirrors/m')).json.branches.find((b: { branch: string }) => b.branch === 'main');
  console.log(`1) aviso tardío del commit anterior -> estado "${state.status}", referencia ${state.base?.slice(0, 7)} (B=${B.slice(0, 7)})`);
  console.log(`   salida: ${late.trim().split('\n').slice(0, 4).join(' | ')}`);
  console.log(`   avisos de problema emitidos: ${notices.length}`);
}

// 2) La API publica en una rama algo distinto de lo que tiene Minigit en esa rama.
{
  const r = await api('POST', '/api/mirrors/m/push', { branch: 'fantasma', commit: A });
  console.log(`2) /push a una rama que Minigit no tiene -> ${r.status} ${r.json?.status ?? r.text.slice(0, 80)}; en GitHub: ${(await head(remotes.github, 'refs/heads/fantasma')).slice(0, 7)}, en Minigit: ${await head(local, 'refs/heads/fantasma')}`);
  const r2 = await api('POST', '/api/mirrors/m/push', { branch: 'main', commit: A });
  const st = (await api('GET', '/api/mirrors/m')).json.branches.find((b: { branch: string }) => b.branch === 'main');
  console.log(`   /push de un commit antiguo a main -> ${r2.status}, estado de main "${st.status}"`);
}

// 3) Ramas con nombres Unicode y raros pero válidos en git.
{
  await g(w, 'checkout', '-q', '-b', 'función/ñandú-✓');
  await commit(w, 'u');
  const out = await g(w, 'push', m.pushUrl, 'función/ñandú-✓');
  const st = (await api('GET', '/api/mirrors/m')).json.branches.map((b: { branch: string; status: string }) => `${b.branch}=${b.status}`);
  console.log(`3) rama Unicode -> push ${out.code}; ramas: ${st.join(', ')}; en GitLab: ${(await head(remotes.gitlab, 'refs/heads/función/ñandú-✓')).slice(0, 7)}`);
  await g(w, 'checkout', '-q', 'main');
}

// 4) Rendimiento con un historial grande: 2000 ramas con 50 eventos cada una.
{
  const { DatabaseSync } = await import('node:sqlite');
  const raw = new DatabaseSync(path.join(tmp, 'data', 'minigit.db'));
  const event = { at: new Date().toISOString(), kind: 'push', commit: A, status: 'in_sync', outcomes: [{ platform: 'github', result: 'ok', detail: 'Replicado.' }, { platform: 'gitlab', result: 'ok', detail: 'Replicado.' }] };
  const insert = raw.prepare('INSERT INTO sync_records (mirror, branch, seq, snapshot) VALUES (?, ?, ?, ?)');
  let size = 0;
  raw.exec('BEGIN');
  for (let i = 0; i < 2000; i++) {
    const snapshot = JSON.stringify({ mirror: 'm', branch: `relleno-${i}`, base: A, status: 'in_sync', pending: null, history: Array(50).fill(event) });
    size += snapshot.length;
    insert.run('m', `relleno-${i}`, 100_000 + i, snapshot);
  }
  raw.exec('COMMIT');
  raw.close();
  let t0 = Date.now();
  const list = await api('GET', '/api/mirrors');
  const tList = Date.now() - t0;
  t0 = Date.now();
  const C = await commit(w, 'c');
  await g(w, 'push', '-q', m.pushUrl, 'main');
  const tPush = Date.now() - t0;
  console.log(`4) estado de ${(size / 1024 / 1024).toFixed(1)} MB -> listar: ${tList} ms (${(list.text.length / 1024 / 1024).toFixed(1)} MB de respuesta); un push: ${tPush} ms; C en GitHub: ${(await head(remotes.github, 'refs/heads/main')) === C}`);
}

// 5) Escrituras y lecturas a la vez en Windows: 40 espejos nuevos mientras se lee sin parar.
{
  let reading = true;
  const errors: number[] = [];
  const reader = (async () => { while (reading) { const r = await api('GET', '/api/mirrors'); if (r.status !== 200) errors.push(r.status); } })();
  const t0 = Date.now();
  const created = await Promise.all(Array.from({ length: 40 }, async (_, i) => (await api('POST', '/api/mirrors', { name: `x${i}`, targets: [{ platform: 'github', remote: await remote(`x${i}a`) }, { platform: 'gitlab', remote: await remote(`x${i}b`) }] })).status));
  reading = false;
  await reader;
  console.log(`5) 40 altas con lecturas continuas: ${created.filter((s) => s === 201).length}/40 en ${Date.now() - t0} ms; lecturas fallidas: ${errors.length} ${[...new Set(errors)]}`);
}

console.log(`errores internos: ${internal.length}`, internal.slice(-3));
server.close();
server.closeAllConnections?.();
await rm(tmp, { recursive: true, force: true }).catch(() => undefined);
process.exit(0);
