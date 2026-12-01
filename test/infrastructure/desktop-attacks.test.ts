import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const DESKTOP = fileURLToPath(new URL('../../src/desktop.ts', import.meta.url));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Intentos de romper la app de escritorio de verdad: archivos viejos, puertos ocupados, aperturas a la vez,
// cierres bruscos y credenciales dañadas.
describe('app de escritorio: intentos de romperla', () => {
  let tmp: string;
  let n = 0;
  const running: ChildProcess[] = [];

  before(async () => {
    tmp = await mkdtemp(path.join(tmpdir(), 'minigit ataques escritorio '));
  });
  after(async () => {
    for (const p of running) if (p.exitCode === null && p.signalCode === null) p.kill();
    await sleep(500);
    await rm(tmp, { recursive: true, force: true, maxRetries: 5 });
  });

  const env = (dataDir: string): NodeJS.ProcessEnv => {
    const e: NodeJS.ProcessEnv = { ...process.env, MINIGIT_DATA_DIR: dataDir, MINIGIT_NO_DIALOG: '1', MINIGIT_DESKTOP_PORT: '7300', MINIGIT_DESKTOP_NO_BROWSER: '1' };
    for (const k of Object.keys(e)) if (/^(GITHUB|GITLAB|FORGEJO)_/.test(k)) delete e[k];
    return e;
  };
  const launch = (dataDir: string, ...args: string[]) => {
    const child = spawn(process.execPath, [DESKTOP, '--background', ...args], { env: env(dataDir), stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
    let err = '';
    child.stderr!.on('data', (c) => (err += c));
    const exit = new Promise<{ code: number | null; err: string }>((r) => child.once('exit', (code) => r({ code, err })));
    running.push(child);
    return { child, exit };
  };
  const dir = async () => {
    const d = path.join(tmp, `d${n++}`);
    await mkdir(d, { recursive: true });
    return d;
  };
  const up = async (dataDir: string, pid: number) => {
    for (let i = 0; i < 600; i++) {
      const info = await readFile(path.join(dataDir, 'desktop.json'), 'utf8').then(JSON.parse, () => null);
      if (info?.pid === pid) {
        const ok = await fetch(`http://127.0.0.1:${info.port}/healthz`).then((r) => r.ok, () => false);
        if (ok) return info.port as number;
      }
      await sleep(100);
    }
    throw new Error('la app no arrancó');
  };
  const token = async (dataDir: string) => (await readFile(path.join(dataDir, 'secrets', 'api-token'), 'utf8')).trim();
  const quit = async (dataDir: string, port: number) =>
    fetch(`http://127.0.0.1:${port}/api/desktop/quit`, { method: 'POST', headers: { Authorization: `Bearer ${await token(dataDir)}`, Origin: `http://127.0.0.1:${port}` } });

  it('un desktop.json viejo que apunta a otro servicio que contesta no impide arrancar', async () => {
    const d = await dir();
    // Otro programa (u otro Minigit) en ese puerto, que contesta a /healthz pero no es esta app.
    const other: Server = createServer((req, res) => {
      res.writeHead(req.url === '/healthz' ? 200 : 401);
      res.end('ok');
    });
    await new Promise<void>((r) => other.listen(0, '127.0.0.1', r));
    const port = (other.address() as AddressInfo).port;
    await writeFile(path.join(d, 'desktop.json'), JSON.stringify({ port, pid: 1 }));
    try {
      const app = launch(d);
      const real = await up(d, app.child.pid!);
      assert.notEqual(real, port);
      assert.equal((await quit(d, real)).status, 202);
      assert.equal((await app.exit).code, 0);
    } finally {
      other.close();
    }
  });

  it('tras un cierre brusco (sin limpiar nada) vuelve a arrancar', async () => {
    const d = await dir();
    const first = launch(d);
    await up(d, first.child.pid!);
    first.child.kill('SIGKILL');
    await first.exit;
    assert.ok(existsSync(path.join(d, 'desktop.json')) && existsSync(path.join(d, 'minigit.lock')), 'quedan los archivos del cierre brusco');
    const second = launch(d);
    const port = await up(d, second.child.pid!);
    await quit(d, port);
    assert.equal((await second.exit).code, 0);
  });

  it('dos aperturas a la vez: una arranca y la otra se va sin error', async () => {
    const d = await dir();
    const a = launch(d);
    const b = launch(d);
    const first = await Promise.race([a.exit.then(() => 'a'), b.exit.then(() => 'b')]);
    const winner = first === 'a' ? b : a;
    const loser = first === 'a' ? a : b;
    const lost = await loser.exit;
    assert.equal(lost.code, 0, `la que sobra sale sin error: ${lost.err}`);
    const port = await up(d, winner.child.pid!);
    await quit(d, port);
    assert.equal((await winner.exit).code, 0);
  });

  it('con las credenciales dañadas arranca, lo dice, no deja guardar encima sin querer y se puede empezar de nuevo', async () => {
    const d = await dir();
    const app = launch(d);
    const port = await up(d, app.child.pid!);
    const h = { Authorization: `Bearer ${await token(d)}`, Origin: `http://127.0.0.1:${port}`, 'Content-Type': 'application/json' };
    const save = (values: Record<string, string>, family = 'github') =>
      fetch(`http://127.0.0.1:${port}/api/setup/accounts`, { method: 'POST', headers: h, body: JSON.stringify({ family, account: '', values }) });
    assert.equal((await save({ TOKEN: 'ghp_original' })).status, 200);
    await quit(d, port);
    await app.exit;
    // Alguien (o un disco) estropea el archivo.
    await writeFile(path.join(d, 'secrets', 'credentials.enc'), '{"v":1,"protection":"file","iv":"AAAA","tag":"AAAA","data":"AAAA"}');
    const again = launch(d);
    const port2 = await up(d, again.child.pid!);
    const h2 = { ...h, Origin: `http://127.0.0.1:${port2}` };
    const setup = (await (await fetch(`http://127.0.0.1:${port2}/api/setup/accounts`, { headers: h2 })).json()) as any;
    assert.match(setup.problem, /descifrar|dañado|Falta la clave/);
    const blocked = await fetch(`http://127.0.0.1:${port2}/api/setup/accounts`, { method: 'POST', headers: h2, body: JSON.stringify({ family: 'gitlab', account: '', values: { TOKEN: 'glpat-nuevo' } }) });
    assert.equal(blocked.status, 409, 'no se guarda encima de lo que no se pudo leer');
    const reset = await fetch(`http://127.0.0.1:${port2}/api/setup/accounts/reset`, { method: 'POST', headers: h2, body: '{}' });
    assert.equal(reset.status, 200);
    assert.equal(((await reset.json()) as any).problem, null);
    const ok = await fetch(`http://127.0.0.1:${port2}/api/setup/accounts`, { method: 'POST', headers: h2, body: JSON.stringify({ family: 'gitlab', account: '', values: { TOKEN: 'glpat-nuevo' } }) });
    assert.equal(ok.status, 200);
    await quit(d, port2);
    assert.equal((await again.exit).code, 0);
  });

  it('si no puede arrancar, sale con error y lo deja en el registro (sin quedarse colgada)', async () => {
    const d = await dir();
    // La carpeta de datos es un archivo: no se puede usar.
    const file = path.join(d, 'no-es-carpeta');
    await writeFile(file, 'x');
    const app = launch(file);
    const result = await Promise.race([app.exit, sleep(30_000).then(() => ({ code: -1, err: 'colgada' }))]);
    assert.equal(result.code, 1, result.err);
  });

  it('abrirla otra vez sin --background con una app en marcha no arranca otra', async () => {
    const d = await dir();
    const app = launch(d);
    const port = await up(d, app.child.pid!);
    // Sin --background (como al pulsar el acceso directo), pero sin abrir el navegador de verdad.
    const second = spawn(process.execPath, [DESKTOP], { env: env(d), stdio: 'ignore', windowsHide: true });
    running.push(second);
    const code = await new Promise((r) => second.once('exit', r));
    assert.equal(code, 0);
    assert.equal(JSON.parse(await readFile(path.join(d, 'desktop.json'), 'utf8')).pid, app.child.pid);
    await quit(d, port);
    await app.exit;
  });
});
