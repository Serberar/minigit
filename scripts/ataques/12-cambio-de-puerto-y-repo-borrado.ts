import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const root = new URL('../../', import.meta.url).href;
const { createMinigit } = await import(root + 'src/bootstrap.ts');
const { loadConfig } = await import(root + 'src/infrastructure/config/config.ts');
const { loadSecrets } = await import(root + 'src/infrastructure/config/secrets.ts');
const { runGit } = await import(root + 'src/infrastructure/out/git/run-git.ts');
const { LocalConnector } = await import(root + 'test/support/local-connector.ts');

const tmp = await mkdtemp(path.join(tmpdir(), 'mg-r9-'));
const cfg = path.join(tmp, 'gitconfig');
await writeFile(cfg, '[user]\n\tname = x\n\temail = x@x\n');
Object.assign(process.env, { GIT_CONFIG_GLOBAL: cfg, GIT_CONFIG_NOSYSTEM: '1' });
console.warn = () => undefined;
const internal: string[] = [];
console.error = (...a: unknown[]) => internal.push(String(a[1] ?? a[0]).split('\n')[0]!.slice(0, 140));
const g = (cwd: string, ...a: string[]) => runGit(a, { cwd });
const bare = async (n: string) => { const p = path.join(tmp, 'r', `${n}.git`); await g(tmp, 'init', '-q', '--bare', '--initial-branch=main', p); return p; };

let port = 4987;
const start = async (p: number) => {
  port = p;
  const config = loadConfig({ MINIGIT_PORT: String(p), MINIGIT_DATA_DIR: 'data' }, tmp);
  const secrets = await loadSecrets(config);
  const parts = createMinigit({ config, secrets, gitProtocols: ['file'], connectors: [new LocalConnector('uno', 'Uno'), new LocalConnector('dos', 'Dos')] });
  await parts.app.recoverInterrupted.execute();
  await new Promise<void>((r) => parts.server.listen(p, '127.0.0.1', r));
  return { ...parts, secrets };
};
let mg = await start(4987);
const api = async (method: string, p: string, body?: unknown) => {
  const res = await fetch(`http://127.0.0.1:${port}${p}`, { method, headers: { Authorization: `Bearer ${mg.secrets.apiToken}`, 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
  return { status: res.status, text: await res.text() };
};

// Preparar 50 espejos.
for (let i = 0; i < 50; i++) await api('POST', '/api/mirrors', { name: `e${i}`, targets: [{ platform: 'uno', remote: await bare(`e${i}a`) }, { platform: 'dos', remote: await bare(`e${i}b`) }] });

// 1) Rendimiento del listado con 50 espejos, y 10 listados a la vez.
{
  let t0 = Date.now();
  await api('GET', '/api/mirrors');
  const one = Date.now() - t0;
  t0 = Date.now();
  const many = await Promise.all(Array.from({ length: 10 }, () => api('GET', '/api/mirrors')));
  console.log(`1) listar 50 espejos: ${one} ms; 10 listados a la vez: ${Date.now() - t0} ms (estados ${[...new Set(many.map((m) => m.status))]})`);
}

// 2) Cambio de puerto: ¿siguen funcionando los hooks de los espejos existentes?
{
  mg.server.close();
  mg.server.closeAllConnections?.();
  mg = await start(4986);
  const w = path.join(tmp, 'w');
  await g(tmp, 'init', '-q', '--initial-branch=main', w);
  await writeFile(path.join(w, 'a'), 'a');
  await g(w, 'add', '.');
  await g(w, 'commit', '-q', '-m', 'a');
  const push = await g(w, 'push', path.join(tmp, 'data', 'repos', 'e0.git'), 'main');
  console.log(`2) tras cambiar de puerto, push a un espejo existente -> ${push.stderr.split(/\r?\n/).find((l: string) => l.includes('Minigit')) ?? '(sin respuesta de Minigit)'}`);
}

// 3) Un repositorio borrado a mano: ¿se rompe todo?
{
  await rm(path.join(tmp, 'data', 'repos', 'e7.git'), { recursive: true, force: true });
  const list = await api('GET', '/api/mirrors');
  const detail = await api('GET', '/api/mirrors/e7');
  console.log(`3) con el repositorio de e7 borrado -> listar todos: ${list.status}; ver e7: ${detail.status} ${detail.text.slice(0, 80)}`);
  mg.server.close();
  mg.server.closeAllConnections?.();
  mg = await start(4986);
  const again = await api('GET', '/api/mirrors');
  console.log(`   tras reiniciar -> listar todos: ${again.status}`);
}
console.log(`errores internos: ${internal.length}`, internal.slice(-2));
mg.server.close();
mg.server.closeAllConnections?.();
await rm(tmp, { recursive: true, force: true }).catch(() => undefined);
process.exit(0);
