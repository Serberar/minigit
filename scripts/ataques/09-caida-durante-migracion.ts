// El servidor muere en mitad de una primera migración: ¿cómo queda el espejo al volver a arrancar?
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const root = new URL('../../', import.meta.url).href;
const { createMinigit } = await import(root + 'src/bootstrap.ts');
const { loadConfig } = await import(root + 'src/infrastructure/config/config.ts');
const { loadSecrets } = await import(root + 'src/infrastructure/config/secrets.ts');
const { runGit } = await import(root + 'src/infrastructure/out/git/run-git.ts');
const { LocalConnector } = await import(root + 'test/support/local-connector.ts');

const tmp = await mkdtemp(path.join(tmpdir(), 'mg-r6-'));
const cfg = path.join(tmp, 'gitconfig');
await writeFile(cfg, '[user]\n\tname = x\n\temail = x@x\n');
Object.assign(process.env, { GIT_CONFIG_GLOBAL: cfg, GIT_CONFIG_NOSYSTEM: '1' });
console.warn = () => undefined;
console.error = () => undefined;
const g = (cwd: string, ...a: string[]) => runGit(a, { cwd });
const bare = async (n: string) => { const p = path.join(tmp, 'r', `${n}.git`); await g(tmp, 'init', '-q', '--bare', '--initial-branch=main', p); return p; };

const port = 4996;
const config = loadConfig({ MINIGIT_PORT: String(port), MINIGIT_DATA_DIR: 'data' }, tmp);
const secrets = await loadSecrets(config);
const start = async () => {
  const parts = createMinigit({ config, secrets, gitProtocols: ['file'], connectors: [new LocalConnector('uno', 'Uno'), new LocalConnector('dos', 'Dos')] });
  await new Promise<void>((r) => parts.server.listen(port, '127.0.0.1', r));
  return parts;
};
const api = async (method: string, p: string, body?: unknown) => {
  const res = await fetch(`http://127.0.0.1:${port}${p}`, { method, headers: { Authorization: `Bearer ${secrets.apiToken}`, 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
  return `${res.status} ${(await res.text()).slice(0, 110)}`;
};

// Origen con contenido.
const src = await bare('src');
const w = path.join(tmp, 'w');
await g(tmp, 'init', '-q', '--initial-branch=main', w);
await writeFile(path.join(w, 'a'), 'a');
await g(w, 'add', '.');
await g(w, 'commit', '-q', '-m', 'a');
await g(w, 'push', '-q', src, 'main');

let minigit = await start();
await api('POST', '/api/mirrors', { name: 'm', targets: [{ platform: 'uno', remote: src }, { platform: 'dos', remote: await bare('dst') }] });

// Lo que deja una migración cortada a mitad: el repositorio marcado como ocupado y las ramas ya traídas,
// pero sin estado guardado (el proceso murió antes).
const repo = path.join(tmp, 'data', 'repos', 'm.git');
await writeFile(path.join(repo, 'minigit-busy'), 'se está haciendo la primera migración de este espejo.\n');
await g(repo, 'fetch', '-q', src, '+refs/heads/*:refs/heads/*');
minigit.server.close();
minigit.server.closeAllConnections?.();

// Vuelve a arrancar.
minigit = await start();
console.log('recuperación:', JSON.stringify(await minigit.app.recoverInterrupted.execute()));
const push = await g(w, 'push', path.join(tmp, 'data', 'repos', 'm.git'), 'main');
console.log(`tras reiniciar, push a Minigit -> código ${push.code}: ${push.stderr.split(/\r?\n/).find((l: string) => l.includes('Minigit')) ?? ''}`);
console.log(`tras reiniciar, repetir la migración -> ${await api('POST', '/api/mirrors/m/migrate', { source: 'uno' })}`);
minigit.server.close();
minigit.server.closeAllConnections?.();
await rm(tmp, { recursive: true, force: true }).catch(() => undefined);
process.exit(0);
