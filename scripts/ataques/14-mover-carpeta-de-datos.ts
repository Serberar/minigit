// Mover la carpeta de datos, y coste de la reparación al arrancar con 50 espejos.
import { cp, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const root = new URL('../../', import.meta.url).href;
const { createMinigit } = await import(root + 'src/bootstrap.ts');
const { loadConfig } = await import(root + 'src/infrastructure/config/config.ts');
const { loadSecrets } = await import(root + 'src/infrastructure/config/secrets.ts');
const { runGit } = await import(root + 'src/infrastructure/out/git/run-git.ts');
const { LocalConnector } = await import(root + 'test/support/local-connector.ts');

const tmp = await mkdtemp(path.join(tmpdir(), 'mg-r11-'));
const cfg = path.join(tmp, 'gitconfig');
await writeFile(cfg, '[user]\n\tname = x\n\temail = x@x\n');
Object.assign(process.env, { GIT_CONFIG_GLOBAL: cfg, GIT_CONFIG_NOSYSTEM: '1' });
console.warn = () => undefined;
const g = (cwd: string, ...a: string[]) => runGit(a, { cwd });
const bare = async (n: string) => { const p = path.join(tmp, 'r', `${n}.git`); await g(tmp, 'init', '-q', '--bare', '--initial-branch=main', p); return p; };
const port = 4985;
const start = async (dataDir: string) => {
  const config = loadConfig({ MINIGIT_PORT: String(port), MINIGIT_DATA_DIR: dataDir }, tmp);
  const secrets = await loadSecrets(config);
  const parts = createMinigit({ config, secrets, gitProtocols: ['file'], connectors: [new LocalConnector('uno', 'Uno'), new LocalConnector('dos', 'Dos')] });
  const t0 = Date.now();
  await parts.app.recoverInterrupted.execute();
  const repairMs = Date.now() - t0;
  await new Promise<void>((r) => parts.server.listen(port, '127.0.0.1', r));
  return { ...parts, secrets, repairMs };
};

let mg = await start('datos-viejos');
for (let i = 0; i < 50; i++) {
  await fetch(`http://127.0.0.1:${port}/api/mirrors`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${mg.secrets.apiToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: `e${i}`, targets: [{ platform: 'uno', remote: await bare(`e${i}a`) }, { platform: 'dos', remote: await bare(`e${i}b`) }] }),
  });
}
mg.server.close();
mg.server.closeAllConnections?.();

// Se mueve (copia) la carpeta de datos a otro sitio y se arranca desde allí.
await cp(path.join(tmp, 'datos-viejos'), path.join(tmp, 'datos-nuevos'), { recursive: true });
await rm(path.join(tmp, 'datos-viejos'), { recursive: true, force: true });
mg = await start('datos-nuevos');
console.log(`reparación al arrancar con 50 espejos: ${mg.repairMs} ms`);
const w = path.join(tmp, 'w');
await g(tmp, 'init', '-q', '--initial-branch=main', w);
await writeFile(path.join(w, 'a'), 'a');
await g(w, 'add', '.');
await g(w, 'commit', '-q', '-m', 'a');
const push = await g(w, 'push', path.join(tmp, 'datos-nuevos', 'repos', 'e3.git'), 'main');
const hooksPath = (await g(path.join(tmp, 'datos-nuevos', 'repos', 'e3.git'), 'config', 'core.hooksPath')).stdout.trim();
console.log(`tras mover la carpeta de datos: hooksPath=${hooksPath.includes('datos-nuevos') ? 'nuevo' : hooksPath}; push -> ${push.stderr.split(/\r?\n/).find((l: string) => l.includes('Minigit')) ?? '(el hook no se ejecutó)'}`);
mg.server.close();
mg.server.closeAllConnections?.();
await rm(tmp, { recursive: true, force: true }).catch(() => undefined);
process.exit(0);
