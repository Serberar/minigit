import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createMinigit } from '../../src/bootstrap.ts';
import { loadConfig } from '../../src/infrastructure/config/config.ts';
import { loadSecrets, type Secrets } from '../../src/infrastructure/config/secrets.ts';
import { LocalConnector } from '../support/local-connector.ts';

// Servidor propio: estas pruebas provocan bloqueos por intentos fallidos que afectarían a otras.
describe('seguridad HTTP', () => {
  let tmp: string;
  let server: Server;
  let base: string;
  let secrets: Secrets;

  before(async () => {
    tmp = await mkdtemp(path.join(tmpdir(), 'minigit http '));
    const config = loadConfig({ MINIGIT_PORT: '4000', MINIGIT_DATA_DIR: 'data' }, tmp);
    secrets = await loadSecrets(config);
    ({ server } = createMinigit({ config, secrets, connectors: [new LocalConnector('uno', 'Uno')] }));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await rm(tmp, { recursive: true, force: true });
  });

  const get = (headers: Record<string, string>) => fetch(`${base}/api/mirrors`, { headers }).then((r) => r.status);

  it('cerrar sesión revoca la cookie, aunque alguien la haya copiado', async () => {
    const login = await fetch(`${base}/api/session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: secrets.apiToken }),
    });
    const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0]!;
    assert.equal(await get({ Cookie: cookie }), 200);
    await fetch(`${base}/api/session`, { method: 'DELETE', headers: { Cookie: cookie } });
    assert.equal(await get({ Cookie: cookie }), 401);
  });

  it('equivocarse con el token de la API no bloquea el hook', async () => {
    for (let i = 0; i < 12; i++) await get({ Authorization: `Bearer error-${i}` });
    const hook = await fetch(`${base}/api/mirrors/nada/receive`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${secrets.hookToken}` },
      body: '',
    });
    assert.equal(hook.status, 200);
  });

  it('las credenciales incorrectas por Bearer también cuentan para el bloqueo', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 12; i++) statuses.push(await get({ Authorization: `Bearer intento-${i}` }));
    // La prueba anterior ya agotó los intentos de esta dirección.
    assert.ok(statuses.every((s) => s === 401 || s === 429));
    assert.equal(statuses.at(-1), 429);
    // Bloqueada esa dirección, ni con el token correcto pasa hasta que acabe la espera.
    assert.equal(await get({ Authorization: `Bearer ${secrets.apiToken}` }), 429);
    // Las peticiones sin credenciales no cuentan ni se bloquean: dan 401.
    assert.equal(await get({}), 401);
  });
});
