// Comprueba el Minigit.exe construido (node scripts/build-exe.ts) de verdad, en carpetas temporales y sin abrir
// el navegador ni ventanas: arranca y sirve la interfaz desde los archivos que lleva dentro, el doble clic se
// vuelve a lanzar sin consola, abrirlo otra vez no arranca otro, y sale limpio.
//   node scripts/exe-check.ts
import { spawn } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const exe = path.join(root, 'dist', process.platform === 'win32' ? 'Minigit.exe' : 'minigit');
if (!existsSync(exe)) {
  console.error('No hay ejecutable: constrúyelo antes con "npm run exe".');
  process.exit(1);
}
const tmp = await mkdtemp(path.join(tmpdir(), 'minigit exe '));
const dataDir = path.join(tmp, 'datos');
const appDir = path.join(tmp, 'app');
const env: NodeJS.ProcessEnv = { ...process.env, MINIGIT_DATA_DIR: dataDir, MINIGIT_APP_DIR: appDir, MINIGIT_DESKTOP_PORT: '7500', MINIGIT_DESKTOP_NO_BROWSER: '1', MINIGIT_NO_DIALOG: '1' };
for (const k of Object.keys(env)) if (/^(GITHUB|GITLAB|FORGEJO)_/.test(k)) delete env[k];
const problems: string[] = [];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const run = (...args: string[]) => {
  const child = spawn(exe, args, { env, stdio: 'ignore', windowsHide: true });
  return new Promise<number | null>((r) => child.once('exit', r));
};
const running = async (): Promise<{ port: number; pid: number } | null> => {
  const info = await readFile(path.join(dataDir, 'desktop.json'), 'utf8').then(JSON.parse, () => null);
  if (!info) return null;
  const ok = await fetch(`http://127.0.0.1:${info.port}/healthz`).then((r) => r.ok, () => false);
  return ok ? info : null;
};
const waitRunning = async (notPid?: number) => {
  for (let i = 0; i < 300; i++) {
    const r = await running();
    if (r && r.pid !== notPid) return r;
    await sleep(200);
  }
  throw new Error('el ejecutable no arrancó (mira datos/minigit.log)');
};
const waitStopped = async () => {
  for (let i = 0; i < 100 && (await running()); i++) await sleep(200);
  return !(await running());
};
const token = async () => (await readFile(path.join(dataDir, 'secrets', 'api-token'), 'utf8')).trim();
const quit = async (port: number) =>
  fetch(`http://127.0.0.1:${port}/api/desktop/quit`, { method: 'POST', headers: { Authorization: `Bearer ${await token()}`, Origin: `http://127.0.0.1:${port}` } });
const check = (ok: unknown, what: string) => {
  if (!ok) problems.push(what);
};

try {
  // 1. Arranca sin ventana y sirve la interfaz desde los archivos que lleva dentro.
  const exited = run('--hidden', '--background');
  const first = await waitRunning();
  const base = `http://127.0.0.1:${first.port}`;
  const auth = { Authorization: `Bearer ${await token()}` };
  const html = await (await fetch(`${base}/`)).text();
  check(html.includes('<script type="module" src="/js/main.js">'), 'no sirve la página de la interfaz');
  check((await fetch(`${base}/js/main.js`)).status === 200, 'no sirve los módulos de la interfaz');
  check((await fetch(`${base}/styles.css`)).status === 200, 'no sirve los estilos');
  const icon = await fetch(`${base}/icono.png`);
  check(icon.status === 200 && icon.headers.get('content-type') === 'image/png', 'no sirve el icono de la ventana');
  const info = (await (await fetch(`${base}/api/info`, { headers: auth })).json()) as { desktop: boolean; local: boolean; version: string };
  check(info.desktop && info.local, `no se identifica como app de escritorio: ${JSON.stringify(info)}`);
  const extracted = readdirSync(appDir).filter((d) => !d.endsWith('.tmp'));
  check(extracted.length === 1 && existsSync(path.join(appDir, extracted[0]!, '.completo')), `archivos de la app extraídos: ${JSON.stringify(extracted)}`);
  check(existsSync(path.join(appDir, extracted[0]!, 'src', 'infrastructure', 'in', 'tray', 'windows-tray.ps1')), 'falta el script de la bandeja');
  // Una cuenta guardada desde la interfaz (cifrada) funciona también desde el .exe.
  const saved = await fetch(`${base}/api/setup/accounts`, {
    method: 'POST',
    headers: { ...auth, Origin: base, 'Content-Type': 'application/json' },
    body: JSON.stringify({ family: 'gitlab', account: 'prueba', values: { TOKEN: 'glpat-del-exe', URL: 'https://127.0.0.1:1' } }),
  });
  check(saved.status === 200, `guardar una cuenta desde el .exe: ${saved.status}`);
  check(!(await readFile(path.join(dataDir, 'secrets', 'credentials.enc'), 'utf8')).includes('glpat-del-exe'), 'la cuenta no se guardó cifrada');
  check((await quit(first.port)).status === 202, 'no responde a salir');
  check((await exited) === 0, 'no sale con código 0');
  check(await waitStopped(), 'sigue en marcha después de salir');
  check(!existsSync(path.join(dataDir, 'desktop.json')), 'no limpia desktop.json al salir');

  if (process.platform === 'win32') {
    // 2. Doble clic: el proceso visible se va enseguida y queda uno sin ventana, con la cuenta de antes.
    const t0 = Date.now();
    check((await run()) === 0, 'el doble clic no termina bien');
    check(Date.now() - t0 < 15_000, 'el doble clic tarda demasiado en soltar la consola');
    const hidden = await waitRunning();
    const accounts = (await (await fetch(`http://127.0.0.1:${hidden.port}/api/accounts`, { headers: { Authorization: `Bearer ${await token()}` } })).json()) as { platform: string; configured: boolean }[];
    check(accounts.some((a) => a.platform === 'gitlab-prueba' && a.configured), 'tras reiniciar no conserva la cuenta guardada');
    // 3. Abrirlo otra vez no arranca otro.
    check((await run()) === 0, 'la segunda apertura no termina bien');
    await sleep(4000);
    const still = await running();
    check(still?.pid === hidden.pid, 'la segunda apertura arrancó otro Minigit');
    await quit(hidden.port);
    check(await waitStopped(), 'el que se abrió con doble clic no sale');
  }
} catch (error) {
  problems.push(error instanceof Error ? error.message : String(error));
  const log = await readFile(path.join(dataDir, 'minigit.log'), 'utf8').catch(() => '');
  if (log) console.error(log.split('\n').slice(-15).join('\n'));
} finally {
  const r = await running();
  if (r) await quit(r.port).catch(() => undefined);
  await waitStopped();
  await rm(tmp, { recursive: true, force: true, maxRetries: 10 }).catch(() => undefined);
}

for (const p of problems) console.log(`  ${p}`);
console.log(problems.length ? 'FALLO' : 'OK');
process.exit(problems.length ? 1 : 0);
