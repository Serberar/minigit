import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const root = new URL('../../', import.meta.url).href;
const { createMinigit } = await import(root + 'src/bootstrap.ts');
const { loadConfig } = await import(root + 'src/infrastructure/config/config.ts');
const { loadSecrets } = await import(root + 'src/infrastructure/config/secrets.ts');
const { builtInConnectors } = await import(root + 'src/infrastructure/out/connectors/connector-registry.ts');

// Carpeta de datos con ruta larga, como la de un usuario real en Windows.
const tmp = await mkdtemp(path.join(tmpdir(), 'mg-limits-'));
const dataDir = path.join(tmp, 'una carpeta con un nombre bastante largo', 'Proyectos personales', 'minigit', 'data');
const cfg = path.join(tmp, 'gitconfig');
await writeFile(cfg, '');
Object.assign(process.env, { GIT_CONFIG_GLOBAL: cfg, GIT_CONFIG_NOSYSTEM: '1' });
const port = 4961;
const config = loadConfig({ MINIGIT_PORT: String(port), MINIGIT_DATA_DIR: dataDir }, tmp);
const secrets = await loadSecrets(config);
const internal: string[] = [];
console.error = (...a: unknown[]) => internal.push(String(a[1] ?? a[0]).slice(0, 300));
const { server } = createMinigit({ config, secrets, connectors: builtInConnectors({}) });
await new Promise<void>((r) => server.listen(port, '127.0.0.1', r));
const name = 'a'.repeat(64);
const res = await fetch(`http://127.0.0.1:${port}/api/mirrors`, {
  method: 'POST',
  headers: { Authorization: `Bearer ${secrets.apiToken}`, 'Content-Type': 'application/json' },
  body: JSON.stringify({ name, targets: [{ platform: 'github', remote: 'https://github.com/u/r.git' }, { platform: 'gitlab', remote: 'https://gitlab.com/u/r.git' }] }),
});
console.log(`nombre de 64 caracteres (ruta de datos de ${dataDir.length}) -> ${res.status} ${(await res.text()).slice(0, 200)}`);
const list = await fetch(`http://127.0.0.1:${port}/api/mirrors`, { headers: { Authorization: `Bearer ${secrets.apiToken}` } });
console.log(`lista después -> ${list.status} ${(await list.text()).slice(0, 80)}`);
console.log('errores internos:', internal);
server.close();
await rm(tmp, { recursive: true, force: true }).catch(() => undefined);
