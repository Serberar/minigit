import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const DESKTOP = fileURLToPath(new URL('../../src/desktop.ts', import.meta.url));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// La app de escritorio de verdad: un proceso en segundo plano con su carpeta de datos (temporal).
describe('app de escritorio de principio a fin', () => {
  let tmp: string;
  let dataDir: string;
  let app: ChildProcess;
  let exited: Promise<number | null>;
  let base: string;
  let token: string;
  const env = () => {
    const e: NodeJS.ProcessEnv = { ...process.env, MINIGIT_DATA_DIR: dataDir, MINIGIT_DESKTOP_PORT: '7400', MINIGIT_DESKTOP_NO_BROWSER: '1', MINIGIT_NO_DIALOG: '1' };
    // Las cuentas del entorno de quien lanza las pruebas no deben colarse.
    for (const k of Object.keys(e)) if (/^(GITHUB|GITLAB|FORGEJO)_/.test(k)) delete e[k];
    return e;
  };
  const launch = (...args: string[]) => spawn(process.execPath, [DESKTOP, ...args], { env: env(), stdio: 'ignore', windowsHide: true });
  const auth = () => ({ Authorization: `Bearer ${token}`, Origin: base });

  before(async () => {
    tmp = await mkdtemp(path.join(tmpdir(), 'minigit app '));
    dataDir = path.join(tmp, 'datos');
    app = launch('--background');
    exited = new Promise((r) => app.once('exit', r));
    // Con todas las pruebas a la vez el equipo va cargado: se le da tiempo.
    for (let i = 0; i < 600 && !existsSync(path.join(dataDir, 'desktop.json')); i++) await sleep(100);
    const running = JSON.parse(await readFile(path.join(dataDir, 'desktop.json'), 'utf8')) as { port: number; pid: number };
    assert.equal(running.pid, app.pid);
    base = `http://127.0.0.1:${running.port}`;
    token = (await readFile(path.join(dataDir, 'secrets', 'api-token'), 'utf8')).trim();
  });

  after(async () => {
    if (app.exitCode === null) app.kill();
    await exited;
    await rm(tmp, { recursive: true, force: true, maxRetries: 5 });
  });

  it('arranca en este equipo, dice que es la app de escritorio y no consulta webhooks', async () => {
    assert.equal((await fetch(`${base}/healthz`)).status, 200);
    const info = (await (await fetch(`${base}/api/info`, { headers: auth() })).json()) as Record<string, unknown>;
    assert.deepEqual([info['local'], info['desktop'], info['publicUrl']], [true, true, null]);
    const settings = (await (await fetch(`${base}/api/settings`, { headers: auth() })).json()) as any;
    assert.equal(settings.reconcile.pollMinutes, 2);
    assert.equal(settings.dataDir, dataDir);
  });

  it('una segunda apertura no arranca otra app', async () => {
    const second = launch('--background');
    const code = await new Promise((r) => second.once('exit', r));
    assert.equal(code, 0);
    assert.equal(JSON.parse(await readFile(path.join(dataDir, 'desktop.json'), 'utf8')).pid, app.pid);
  });

  it('entra con un código de un solo uso, sin escribir el token', async () => {
    const bad = await fetch(`${base}/entrar?codigo=inventado`, { redirect: 'manual' });
    assert.equal(bad.status, 302);
    assert.equal(bad.headers.get('set-cookie'), null);
    // El código lo genera la app al abrir la ventana; aquí se pide como lo haría el icono de la bandeja.
    // (No se puede leer el código desde fuera: solo comprobamos que abrir la ventana responde bien.)
    assert.equal((await fetch(`${base}/api/desktop`, { headers: auth() })).status, 200);
  });

  it('guarda una cuenta cifrada y la usa al momento; el token nunca vuelve', async () => {
    const r = await fetch(`${base}/api/setup/accounts`, {
      method: 'POST',
      headers: { ...auth(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ family: 'gitlab', account: 'trabajo', values: { TOKEN: 'glpat-prueba-e2e', URL: 'https://127.0.0.1:1' } }),
    });
    assert.equal(r.status, 200, await r.clone().text());
    const saved = (await r.json()) as any;
    assert.equal(saved.connector, 'gitlab-trabajo');
    assert.equal(saved.check.ok, false, 'no hay tal servidor: se guarda y se dice');
    const accounts = (await (await fetch(`${base}/api/accounts`, { headers: auth() })).json()) as any[];
    assert.ok(accounts.some((a) => a.platform === 'gitlab-trabajo' && a.configured));
    const setup = await (await fetch(`${base}/api/setup/accounts`, { headers: auth() })).text();
    assert.ok(!setup.includes('glpat-prueba-e2e'));
    assert.match(setup, process.platform === 'win32' ? /"protection":"dpapi"/ : /"protection":"(file|keychain|secret-service)"/);
    const raw = await readFile(path.join(dataDir, 'secrets', 'credentials.enc'), 'utf8');
    assert.ok(!raw.includes('glpat-prueba-e2e'), 'cifrado en el disco');
    const log = await readFile(path.join(dataDir, 'minigit.log'), 'utf8');
    assert.ok(!log.includes('glpat-prueba-e2e'), 'ni en el registro');
  });

  it('sale ordenadamente: libera la carpeta y la siguiente apertura arranca de nuevo con la cuenta guardada', async () => {
    const r = await fetch(`${base}/api/desktop/quit`, { method: 'POST', headers: auth() });
    assert.equal(r.status, 202);
    assert.equal(await exited, 0);
    assert.ok(!existsSync(path.join(dataDir, 'desktop.json')));
    assert.ok(!existsSync(path.join(dataDir, 'minigit.lock')));
    app = launch('--background');
    exited = new Promise((res) => app.once('exit', res));
    for (let i = 0; i < 600 && !existsSync(path.join(dataDir, 'desktop.json')); i++) await sleep(100);
    base = `http://127.0.0.1:${JSON.parse(await readFile(path.join(dataDir, 'desktop.json'), 'utf8')).port}`;
    const accounts = (await (await fetch(`${base}/api/accounts`, { headers: auth() })).json()) as any[];
    assert.ok(accounts.some((a) => a.platform === 'gitlab-trabajo' && a.configured), 'la cuenta sigue tras reiniciar');
    await fetch(`${base}/api/desktop/quit`, { method: 'POST', headers: auth() });
    assert.equal(await exited, 0);
  });
});
