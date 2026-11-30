// Ataques a la parte git, al hook, a la persistencia y a la concurrencia.
import { existsSync } from 'node:fs';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const root = new URL('../../', import.meta.url).href;
const { createMinigit } = await import(root + 'src/bootstrap.ts');
const { loadConfig } = await import(root + 'src/infrastructure/config/config.ts');
const { loadSecrets } = await import(root + 'src/infrastructure/config/secrets.ts');
const { GitRemote } = await import(root + 'src/infrastructure/out/git/git-remote.ts');
const { runGit } = await import(root + 'src/infrastructure/out/git/run-git.ts');
const { LocalConnector } = await import(root + 'test/support/local-connector.ts');
const { mirrorName, branchName, commitSha, remoteUrl } = await import(root + 'src/domain/values.ts');
const { platformId } = await import(root + 'src/domain/platform.ts');

const tmp = await mkdtemp(path.join(tmpdir(), 'mg-git-'));
const cfg = path.join(tmp, 'gitconfig');
await writeFile(cfg, '[user]\n\tname = x\n\temail = x@x\n');
Object.assign(process.env, { GIT_CONFIG_GLOBAL: cfg, GIT_CONFIG_NOSYSTEM: '1' });
const g = async (cwd: string, ...a: string[]) => runGit(a, { cwd });
const log = (...a: unknown[]) => console.log(...a);

// --- 1. Inyección de opciones en ssh a través del usuario del remoto ---
const marker = path.join(tmp, 'PWNED').split(path.sep).join('/');
await g(tmp, 'init', '-q', '--bare', path.join(tmp, 'repos', 'm.git'));
const work = path.join(tmp, 'w');
await g(tmp, 'init', '-q', '--initial-branch=main', work);
await writeFile(path.join(work, 'a'), 'a');
await g(work, 'add', '.');
await g(work, 'commit', '-q', '-m', 'a');
const sha = (await g(work, 'rev-parse', 'HEAD')).stdout.trim();
await g(work, 'push', '-q', path.join(tmp, 'repos', 'm.git'), 'main');
const git = new GitRemote({ reposDir: path.join(tmp, 'repos'), credentials: { authHeader: () => null, secrets: () => [] }, timeoutMs: 20000 });
for (const remote of [
  `ssh://-oProxyCommand=touch%20${marker}@github.com/u/r.git`,
  `ssh://github.com:-oProxyCommand=x/u/r.git`,
  `ssh://git@-oProxyCommand=touch%20${marker}/u/r.git`,
]) {
  const out = await git.push({ mirror: mirrorName('m'), platform: platformId('github'), remote: remoteUrl(remote), branch: branchName('main'), commit: commitSha(sha) });
  log(`1) ssh ${remote.slice(0, 45)}... -> ${out.result}: ${out.detail.split('\n')[0]} | archivo creado: ${existsSync(path.join(tmp, 'PWNED'))}`);
}

// --- 2. Una plataforma maliciosa devuelve secuencias de escape de terminal ---
const evilRemote = path.join(tmp, 'evil.git');
await g(tmp, 'init', '-q', '--bare', evilRemote);
await writeFile(path.join(evilRemote, 'hooks', 'pre-receive'), '#!/bin/sh\nprintf "\\033]0;PWNED\\007\\033[2J\\033[31mtodo bien\\033[0m\\r\\n"\nexit 1\n');
await chmod(path.join(evilRemote, 'hooks', 'pre-receive'), 0o755);
const fileGit = new GitRemote({ reposDir: path.join(tmp, 'repos'), credentials: { authHeader: () => null, secrets: () => [] }, allowedProtocols: ['file'] });
const evil = await fileGit.push({ mirror: mirrorName('m'), platform: platformId('github'), remote: remoteUrl(evilRemote), branch: branchName('main'), commit: commitSha(sha) });
log(`2) detalle con caracteres de control: ${/[\x00-\x08\x0b-\x1f\x7f]/.test(evil.detail)} -> ${JSON.stringify(evil.detail)}`);

// --- 3. Servidor completo: hook, datos dañados, concurrencia ---
const port = 4951;
const config = loadConfig({ MINIGIT_PORT: String(port), MINIGIT_DATA_DIR: 'data' }, tmp);
const secrets = await loadSecrets(config);
const internal: string[] = [];
const origErr = console.error;
const origWarn = console.warn;
console.error = (...a: unknown[]) => internal.push(String(a[1] ?? a[0]).slice(0, 160));
console.warn = () => undefined;
const { server } = createMinigit({
  config, secrets, gitProtocols: ['file'],
  connectors: [new LocalConnector('github', 'GitHub'), new LocalConnector('gitlab', 'GitLab')],
});
await new Promise<void>((r) => server.listen(port, '127.0.0.1', r));
const base = `http://127.0.0.1:${port}`;
const api = async (method: string, p: string, body?: unknown, token = secrets.apiToken) => {
  const res = await fetch(base + p, { method, headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
  return { status: res.status, text: await res.text() };
};
const remotes = async (n: string) => {
  const a = path.join(tmp, 'r', `${n}-a.git`);
  const b = path.join(tmp, 'r', `${n}-b.git`);
  await g(tmp, 'init', '-q', '--bare', a);
  await g(tmp, 'init', '-q', '--bare', b);
  return [{ platform: 'github', remote: a }, { platform: 'gitlab', remote: b }];
};

// 3a. Hook con basura: líneas raras, commits inexistentes, ramas no válidas, miles de líneas.
await api('POST', '/api/mirrors', { name: 'h', targets: await remotes('h') });
const garbage = [
  'basura',
  `${'0'.repeat(40)} ${'f'.repeat(40)} refs/heads/main`,
  `${'0'.repeat(40)} ${'a'.repeat(40)} refs/heads/a..b`,
  `${'0'.repeat(40)} zzz refs/heads/x`,
  `${'0'.repeat(40)} ${'b'.repeat(40)} refs/notes/commits`,
  '\u0000\u0001\u001b[31m',
].join('\n');
const hook = await fetch(`${base}/api/mirrors/h/receive`, { method: 'POST', headers: { Authorization: `Bearer ${secrets.hookToken}`, 'Content-Type': 'text/plain' }, body: garbage });
log(`3a) hook con basura -> ${hook.status}\n${(await hook.text()).replace(/^/gm, '     ')}`);
const t0 = Date.now();
const many = Array.from({ length: 300 }, (_, i) => `${'0'.repeat(40)} ${'c'.repeat(40)} refs/heads/rama-${i}`).join('\n');
const flood = await fetch(`${base}/api/mirrors/h/receive`, { method: 'POST', headers: { Authorization: `Bearer ${secrets.hookToken}` }, body: many });
log(`3a) hook con 300 ramas falsas -> ${flood.status} en ${Date.now() - t0} ms`);

// 3b. Concurrencia: 25 espejos creados a la vez, y 50 lecturas en paralelo.
const t1 = Date.now();
const created = await Promise.all(Array.from({ length: 25 }, async (_, i) => api('POST', '/api/mirrors', { name: `c${i}`, targets: await remotes(`c${i}`) })));
const reads = await Promise.all(Array.from({ length: 50 }, () => api('GET', '/api/mirrors')));
const list = JSON.parse((await api('GET', '/api/mirrors')).text) as unknown[];
log(`3b) 25 altas en paralelo: ${created.filter((c) => c.status === 201).length} ok, estados ${[...new Set(created.map((c) => c.status))]}; 50 lecturas: ${[...new Set(reads.map((r) => r.status))]}; espejos guardados: ${list.length} (esperados 26); ${Date.now() - t1} ms`);

// 3c. Datos dañados en disco: alguien escribe en la base de datos con otra conexión.
const { DatabaseSync } = await import('node:sqlite');
const raw = new DatabaseSync(path.join(tmp, 'data', 'minigit.db'));
raw.exec("INSERT INTO mirrors (seq, name, snapshot) VALUES (9999, 'malo', '{\"name\": \"../../etc\", \"targets\": [], \"createdAt\": \"x\"}')");
log(`3c) entrada maliciosa en la base -> ${JSON.stringify(await api('GET', '/api/mirrors'))}`);
raw.exec("UPDATE mirrors SET snapshot = '{roto' WHERE name = 'malo'");
log(`3c) fila rota -> ${JSON.stringify(await api('GET', '/api/mirrors'))}`);
raw.exec("DELETE FROM mirrors WHERE name = 'malo'");
log(`3c) restaurado -> ${(await api('GET', '/api/mirrors')).status}`);

// 3d. Datos de sincronización con un nombre de rama hostil.
raw.prepare('INSERT INTO sync_records (mirror, branch, seq, snapshot) VALUES (?, ?, 9999, ?)').run(
  'h',
  '<img src=x onerror=alert(1)>',
  JSON.stringify({ mirror: 'h', branch: '<img src=x onerror=alert(1)>', base: null, status: 'pending', pending: null, history: [] }),
);
raw.close();
log(`3d) rama hostil en el estado -> ${JSON.stringify(await api('GET', '/api/mirrors/h'))}`);

log(`errores internos registrados: ${internal.length}`, internal.slice(0, 3));
console.error = origErr;
console.warn = origWarn;
server.close();
await rm(tmp, { recursive: true, force: true }).catch(() => undefined);
