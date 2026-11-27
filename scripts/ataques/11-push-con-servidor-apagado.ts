// Push a Minigit con el servidor apagado: ¿qué dice el estado al volver?
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const root = new URL('../../', import.meta.url).href;
const { createMinigit } = await import(root + 'src/bootstrap.ts');
const { loadConfig } = await import(root + 'src/infrastructure/config/config.ts');
const { loadSecrets } = await import(root + 'src/infrastructure/config/secrets.ts');
const { runGit } = await import(root + 'src/infrastructure/out/git/run-git.ts');
const { LocalConnector } = await import(root + 'test/support/local-connector.ts');

const tmp = await mkdtemp(path.join(tmpdir(), 'mg-r8-'));
const cfg = path.join(tmp, 'gitconfig');
await writeFile(cfg, '[user]\n\tname = x\n\temail = x@x\n');
Object.assign(process.env, { GIT_CONFIG_GLOBAL: cfg, GIT_CONFIG_NOSYSTEM: '1' });
console.warn = () => undefined;
console.error = () => undefined;
const g = (cwd: string, ...a: string[]) => runGit(a, { cwd });
const bare = async (n: string) => { const p = path.join(tmp, 'r', `${n}.git`); await g(tmp, 'init', '-q', '--bare', '--initial-branch=main', p); return p; };
const port = 4989;
const config = loadConfig({ MINIGIT_PORT: String(port), MINIGIT_DATA_DIR: 'data' }, tmp);
const secrets = await loadSecrets(config);
const start = async () => {
  const parts = createMinigit({ config, secrets, gitProtocols: ['file'], connectors: [new LocalConnector('uno', 'Uno'), new LocalConnector('dos', 'Dos')] });
  await new Promise<void>((r) => parts.server.listen(port, '127.0.0.1', r));
  return parts;
};
const api = async (method: string, p: string, body?: unknown) => {
  const res = await fetch(`http://127.0.0.1:${port}${p}`, { method, headers: { Authorization: `Bearer ${secrets.apiToken}`, 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
  return res.json();
};
const commit = async (w: string, f: string) => { await writeFile(path.join(w, f), f); await g(w, 'add', '.'); await g(w, 'commit', '-q', '-m', f); return (await g(w, 'rev-parse', 'HEAD')).stdout.trim(); };

const remotes = { uno: await bare('uno'), dos: await bare('dos') };
let minigit = await start();
const m = await api('POST', '/api/mirrors', { name: 'm', targets: [{ platform: 'uno', remote: remotes.uno }, { platform: 'dos', remote: remotes.dos }] });
const w = path.join(tmp, 'w');
await g(tmp, 'init', '-q', '--initial-branch=main', w);
await commit(w, 'a');
await g(w, 'push', '-q', m.pushUrl, 'main');

// Servidor apagado: dos push (uno en main y una rama nueva).
minigit.server.close();
minigit.server.closeAllConnections?.();
const B = await commit(w, 'b');
const down = await g(w, 'push', m.pushUrl, 'main');
await g(w, 'checkout', '-q', '-b', 'nueva');
await commit(w, 'c');
await g(w, 'push', '-q', m.pushUrl, 'nueva');
console.log(`con el servidor apagado, push -> código ${down.code}: ${down.stderr.split(/\r?\n/).find((l: string) => l.includes('Minigit')) ?? ''}`);

minigit = await start();
await minigit.app.recoverInterrupted.execute();
await new Promise((r) => setTimeout(r, 1500));
const state = await api('GET', '/api/mirrors/m');
console.log(`al volver: ${state.branches.map((b: { branch: string; status: string; outdated: boolean }) => `${b.branch}=${b.status}${b.outdated ? ' (sin replicar)' : ''}`).join(', ')}`);
const synced = await api('POST', '/api/mirrors/m/sync');
console.log(`sincronizar -> ${JSON.stringify(synced.branches.map((b: { branch: string; status: string }) => `${b.branch}=${b.status}`))}, errores ${synced.errors.length}`);
const platformMain = (await g(remotes.uno, 'rev-parse', 'refs/heads/main')).stdout.trim();
console.log(`main en Minigit: ${B.slice(0, 7)}; main en la plataforma: ${platformMain.slice(0, 7)}; ¿replicado? ${platformMain === B}`);
console.log(`rama "nueva" en la plataforma: ${(await g(remotes.uno, 'rev-parse', '--verify', '-q', 'refs/heads/nueva')).stdout.trim().slice(0, 7) || '(no existe)'}`);
minigit.server.close();
minigit.server.closeAllConnections?.();
await rm(tmp, { recursive: true, force: true }).catch(() => undefined);
process.exit(0);
