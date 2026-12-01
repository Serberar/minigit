import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createMinigit, type MinigitInstance } from '../../src/bootstrap.ts';
import { loadConfig } from '../../src/infrastructure/config/config.ts';
import { loadSecrets, type Secrets } from '../../src/infrastructure/config/secrets.ts';
import { LocalConnector } from '../support/local-connector.ts';

// La interfaz HTTP de la app de escritorio, en el mismo proceso: entrar con código, arranque y salida.
describe('HTTP de la app de escritorio', () => {
  let tmp: string;
  let desktop: MinigitInstance;
  let server: MinigitInstance;
  let secrets: Secrets;
  let base: string;
  let serverBase: string;
  const calls: string[] = [];
  let autostart = false;

  const listen = async (i: MinigitInstance) => {
    await new Promise<void>((r) => i.server.listen(0, '127.0.0.1', r));
    return `http://127.0.0.1:${(i.server.address() as AddressInfo).port}`;
  };

  before(async () => {
    tmp = await mkdtemp(path.join(tmpdir(), 'minigit escritorio http '));
    const config = loadConfig({ MINIGIT_DATA_DIR: 'a' }, tmp);
    secrets = await loadSecrets(config);
    desktop = createMinigit({
      config,
      secrets,
      connectors: [new LocalConnector('uno', 'Uno')],
      desktop: {
        autostart: async () => autostart,
        setAutostart: async (on) => {
          calls.push(`autostart:${on}`);
          autostart = on;
        },
        openWindow: async () => void calls.push('open'),
        update: () => ({ current: '1.0.0', available: null, page: null, canInstall: false, checkedAt: null, error: null, installing: false }),
        checkUpdate: async () => ({ current: '1.0.0', available: '1.1.0', page: 'https://github.com/x/releases/tag/v1.1.0', canInstall: true, checkedAt: 'ahora', error: null, installing: false }),
        installUpdate: async () => {
          throw new Error('No hay ninguna versión nueva.');
        },
        openLink: async (url) => {
          if (!url.startsWith('https://')) throw new Error(`Dirección no permitida: ${url}`);
          calls.push(`link:${url}`);
        },
        quit: () => calls.push('quit'),
      },
    });
    base = await listen(desktop);
    const other = loadConfig({ MINIGIT_DATA_DIR: 'b' }, tmp);
    server = createMinigit({ config: other, secrets: await loadSecrets(other), connectors: [new LocalConnector('uno', 'Uno')] });
    serverBase = await listen(server);
  });

  after(async () => {
    for (const i of [desktop, server]) {
      await new Promise((r) => i.server.close(r));
      i.close();
    }
    await rm(tmp, { recursive: true, force: true });
  });

  it('un código válido abre sesión una vez; después, y con uno inventado, se vuelve a pedir el token', async () => {
    const code = desktop.auth.loginCode();
    const ok = await fetch(`${base}/entrar?codigo=${code}`, { redirect: 'manual' });
    assert.equal(ok.status, 302);
    assert.equal(ok.headers.get('location'), '/');
    const cookie = ok.headers.get('set-cookie')!.split(';')[0]!;
    assert.match(cookie, /^minigit_session=/);
    assert.equal((await fetch(`${base}/api/overview`, { headers: { Cookie: cookie } })).status, 200, 'la sesión vale');
    const again = await fetch(`${base}/entrar?codigo=${code}`, { redirect: 'manual' });
    assert.equal(again.headers.get('set-cookie'), null, 'el código ya se gastó');
    assert.equal((await fetch(`${base}/entrar`, { method: 'POST', redirect: 'manual' })).status, 405);
  });

  it('actualizaciones: el estado, comprobar ahora e instalar (sin versión nueva, un conflicto con el motivo)', async () => {
    const auth = { Authorization: `Bearer ${secrets.apiToken}`, Origin: base };
    assert.equal((await fetch(`${base}/api/desktop/update`)).status, 401);
    assert.equal(((await (await fetch(`${base}/api/desktop/update`, { headers: auth })).json()) as { available: null }).available, null);
    const checked = (await (await fetch(`${base}/api/desktop/update/check`, { method: 'POST', headers: auth })).json()) as { available: string };
    assert.equal(checked.available, '1.1.0');
    const install = await fetch(`${base}/api/desktop/update/install`, { method: 'POST', headers: auth });
    assert.equal(install.status, 409);
    assert.match(((await install.json()) as { error: string }).error, /No hay ninguna versión nueva/);
  });

  it('arranque automático, abrir la ventana y salir, solo con sesión', async () => {
    const auth = { Authorization: `Bearer ${secrets.apiToken}`, Origin: base, 'Content-Type': 'application/json' };
    assert.equal((await fetch(`${base}/api/desktop`)).status, 401);
    assert.deepEqual(await (await fetch(`${base}/api/desktop`, { headers: auth })).json(), { autostart: false });
    const on = await fetch(`${base}/api/desktop/autostart`, { method: 'POST', headers: auth, body: JSON.stringify({ enabled: true }) });
    assert.deepEqual(await on.json(), { autostart: true });
    assert.equal((await fetch(`${base}/api/desktop/autostart`, { method: 'POST', headers: auth, body: JSON.stringify({ enabled: 'sí' }) })).status, 400);
    assert.equal((await fetch(`${base}/api/desktop/open`, { method: 'POST', headers: auth })).status, 204);
    assert.equal((await fetch(`${base}/api/desktop/open-link`, { method: 'POST', headers: auth, body: JSON.stringify({ url: 'https://gitlab.com/-/user_settings/personal_access_tokens' }) })).status, 204);
    assert.equal((await fetch(`${base}/api/desktop/open-link`, { method: 'POST', headers: auth, body: JSON.stringify({ url: 'file:///C:/x' }) })).status, 400);
    assert.equal((await fetch(`${base}/api/desktop/quit`, { method: 'POST', headers: auth })).status, 202);
    await new Promise((r) => setTimeout(r, 200));
    assert.deepEqual(calls, ['autostart:true', 'open', 'link:https://gitlab.com/-/user_settings/personal_access_tokens', 'quit']);
  });

  it('en un servidor no existen ni la entrada con código ni los controles de escritorio, ni las cuentas desde la interfaz', async () => {
    const auth = { Authorization: `Bearer ${(await loadSecrets(loadConfig({ MINIGIT_DATA_DIR: 'b' }, tmp))).apiToken}` };
    assert.equal((await fetch(`${serverBase}/entrar?codigo=x`, { redirect: 'manual' })).status, 404);
    assert.equal((await fetch(`${serverBase}/api/desktop`, { headers: auth })).status, 404);
    assert.equal((await fetch(`${serverBase}/api/setup/accounts`, { headers: auth })).status, 404);
  });
});
