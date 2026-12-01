// App de escritorio: Minigit en este equipo, en segundo plano, con un icono en la bandeja (Windows) y su
// interfaz en el navegador. Sin servidor en internet: cada equipo tiene su Minigit, y las plataformas son lo
// que comparten. Sin webhooks (no hay dirección pública): consulta las plataformas cada pocos minutos.
//
//   node src/desktop.ts               arranca (o, si ya está en marcha, abre su ventana)
//   node src/desktop.ts --background  arranca sin abrir el navegador (al iniciar sesión)
//   node src/desktop.ts --install     acceso directo en el menú Inicio y arranque al iniciar sesión
//   node src/desktop.ts --uninstall   quita ambos y para la app (los datos se quedan)
//   node src/desktop.ts --shortcut    acceso directo en el escritorio (sin arrancar la app)
//   --version                         la versión
//   --data-dir=<carpeta>              otra carpeta de datos (también MINIGIT_DATA_DIR)
//
// Como Minigit.exe (scripts/build-exe.ts) funciona igual. Con doble clic se vuelve a lanzar sin ventana de
// consola; --install copia el .exe a %LOCALAPPDATA%ProgramsMinigit y lo usa desde ahí.
import { execFile, spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { isSea } from 'node:sea';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createMinigit, type MinigitInstance } from './bootstrap.ts';
import { reconcileScheduler } from './runtime.ts';
import { loadConfig } from './infrastructure/config/config.ts';
import { acquireDataLock } from './infrastructure/config/data-lock.ts';
import {
  clearRunning,
  DEFAULT_DESKTOP_PORT,
  desktopDataDir,
  freePort,
  installedExePath,
  openAppWindow,
  openExternal,
  pngToIco,
  readRunning,
  startMenuShortcut,
  systemAutostart,
  windowsLauncher,
  windowsDesktopFolder,
  windowsLauncherFile,
  windowsShortcut,
  writeRunning,
} from './infrastructure/config/desktop.ts';
import { fileLogWriter } from './infrastructure/config/log-file.ts';
import { createLogger, type Logger } from './infrastructure/config/logger.ts';
import { loadSecrets } from './infrastructure/config/secrets.ts';
import { checkTools } from './infrastructure/config/tools.ts';
import { Updater } from './infrastructure/config/updater.ts';
import { startTray, type Tray } from './infrastructure/in/tray/tray.ts';
import type { ConnectorRegistry } from './infrastructure/out/connectors/connector-registry.ts';
import { StoredConnectorSetup } from './infrastructure/out/connectors/setup.ts';
import { DesktopNotifier } from './infrastructure/out/notify/desktop-notifier.ts';
import { CredentialVault, systemKeyStores } from './infrastructure/out/vault/vault.ts';

const SEA = isSea();
const SCRIPT = fileURLToPath(import.meta.url);
const PACKAGE = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string; updates: string };
const VERSION = PACKAGE.version;
const TRAY_SCRIPT = fileURLToPath(new URL('./infrastructure/in/tray/windows-tray.ps1', import.meta.url));
const argv = process.argv.slice(2);
const args = new Set(argv);
const background = args.has('--background');
// Sin ventana (lanzada por el lanzador): un error se dice en una ventana de aviso.
const hidden = args.has('--hidden');
// Lo que se hace y termina, sin arrancar la app.
const ACTIONS = ['--install', '--uninstall', '--shortcut', '--version'];
const dataDir = desktopDataDir(process.env, process.platform, undefined, argv);
const tokenFile = path.join(dataDir, 'secrets', 'api-token');
// Las sesiones de la app duran mucho: tú no conoces el token (la app entra por ti al abrir la ventana).
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
// Lo que se ejecuta al iniciar sesión (sin ventana), siempre con esta carpeta de datos.
const launcher = path.join(dataDir, 'minigit.vbs');
// El programa de la app: el .exe (el instalado, si lo está) o node con este script.
const appCommand = (): string[] => {
  if (!SEA) return [process.execPath, SCRIPT];
  return [process.platform === 'win32' && existsSync(installedExePath()) ? installedExePath() : process.execPath];
};
const startArgv = (): string[] => (process.platform === 'win32' ? ['wscript.exe', launcher, '--background'] : [...appCommand(), `--data-dir=${dataDir}`, '--background']);
// Para pruebas: nunca abrir el navegador ni ventanas de aviso.
const NO_BROWSER = process.env['MINIGIT_DESKTOP_NO_BROWSER'] === '1';
const NO_DIALOG = process.env['MINIGIT_NO_DIALOG'] === '1';

const logFile = path.join(dataDir, 'minigit.log');
let toFile: (line: string) => void = () => undefined;
try {
  toFile = fileLogWriter(logFile);
} catch {
  // Sin carpeta de datos usable no hay registro; el error se dirá al arrancar.
}
const known: string[] = [];
let registry: ConnectorRegistry | null = null;
const logger: Logger = createLogger({
  format: 'text',
  level: 'info',
  secrets: () => [...known, ...(registry?.secrets() ?? [])],
  write: (line, level) => {
    toFile(line);
    if (process.stdout.isTTY && !hidden) (level === 'error' || level === 'warn' ? process.stderr : process.stdout).write(`${line}\n`);
  },
});

// No puede arrancar: se dice (en una ventana si no hay consola) y se sale con error. La ventana va en un
// proceso aparte que sobrevive a este, para que dé tiempo a leerla.
function fail(message: string): void {
  logger.error(`Minigit no arranca: ${message}`, { event: 'desktop_failed' });
  console.error(`Minigit no arranca: ${message}`);
  if ((!process.stdout.isTTY || hidden) && process.platform === 'win32' && !NO_DIALOG) {
    try {
      const box = spawn(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', "Add-Type -AssemblyName PresentationFramework; [void][System.Windows.MessageBox]::Show($env:MG_MSG, 'Minigit')"],
        { detached: true, stdio: 'ignore', windowsHide: true, env: { ...process.env, MG_MSG: `Minigit no arranca: ${message}\n\nRegistro: ${logFile}` } },
      );
      box.unref();
    } catch {
      // Queda en el registro.
    }
  }
  process.exitCode = 1;
  setTimeout(() => process.exit(1), 300);
}

const readToken = () => readFile(tokenFile, 'utf8').then((t) => t.trim());

// La app de escritorio que ya está en marcha con esta carpeta de datos: su puerto. Se comprueba con el token
// de esta carpeta (un archivo viejo puede apuntar a un puerto que ahora usa otro programa u otro Minigit).
async function alreadyRunning(): Promise<number | null> {
  const running = await readRunning(dataDir);
  if (!running || running.pid === process.pid) return null;
  const token = await readToken().catch(() => null);
  if (!token) return null;
  try {
    const res = await fetch(`http://127.0.0.1:${running.port}/api/desktop`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(3000) });
    return res.ok ? running.port : null;
  } catch {
    return null;
  }
}

// Espera a que la otra app termine de arrancar (al abrirla dos veces seguidas, la otra puede tardar).
async function waitForRunning(ms: number): Promise<number | null> {
  const deadline = Date.now() + ms;
  for (;;) {
    const port = await alreadyRunning();
    if (port || Date.now() >= deadline) return port;
    await new Promise((r) => setTimeout(r, 500));
  }
}

async function askToOpen(port: number): Promise<void> {
  const res = await fetch(`http://127.0.0.1:${port}/api/desktop/open`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${await readToken()}`, Origin: `http://127.0.0.1:${port}` },
    signal: AbortSignal.timeout(5000),
  });
  if (!res.ok) throw new Error(`la app en marcha no abrió la ventana (${res.status}).`);
}

async function writeLauncher(): Promise<void> {
  if (process.platform === 'win32') await writeFile(launcher, windowsLauncherFile(windowsLauncher(appCommand(), dataDir)));
}

const WSCRIPT = path.join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'wscript.exe');
const ICON = path.join(dataDir, 'minigit.ico');

// El icono de los accesos directos (lo dibuja el mismo script que el de la bandeja).
async function writeIcon(): Promise<void> {
  const png = path.join(tmpdir(), `minigit-icono-${process.pid}.png`);
  await new Promise<void>((resolve, reject) =>
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', TRAY_SCRIPT, '-ExportIcon', png], { windowsHide: true, timeout: 30_000 }, (error, _o, stderr) =>
      error ? reject(new Error(String(stderr).trim() || error.message)) : resolve(),
    ),
  );
  await writeFile(ICON, pngToIco(await readFile(png)));
  await rm(png, { force: true });
}

// Acceso directo en el escritorio: abre Minigit (o su ventana, si ya está en marcha), sin consola.
async function desktopShortcut(): Promise<string> {
  if (process.platform !== 'win32') throw new Error('el acceso directo en el escritorio solo se crea en Windows.');
  await mkdir(dataDir, { recursive: true });
  await writeLauncher();
  await writeIcon().catch(() => undefined);
  const file = path.join(await windowsDesktopFolder(), 'Minigit.lnk');
  await windowsShortcut({ file, target: WSCRIPT, args: `"${launcher}"`, icon: ICON, workdir: dataDir });
  return file;
}

// Con el .exe: se copia a su carpeta de programas (si no se está ejecutando ya desde ahí). Si la app instalada
// está en marcha, se para antes (si no, no se podría sustituir el archivo): así instalar también actualiza.
async function installExe(): Promise<void> {
  const target = installedExePath();
  if (path.resolve(process.execPath).toLowerCase() === path.resolve(target).toLowerCase()) return;
  const port = await alreadyRunning();
  if (port) {
    await fetch(`http://127.0.0.1:${port}/api/desktop/quit`, { method: 'POST', headers: { Authorization: `Bearer ${await readToken()}`, Origin: `http://127.0.0.1:${port}` } }).catch(() => undefined);
    for (let i = 0; i < 40 && (await alreadyRunning()); i++) await new Promise((r) => setTimeout(r, 500));
  }
  await mkdir(path.dirname(target), { recursive: true });
  for (let attempt = 1; ; attempt++) {
    try {
      await copyFile(process.execPath, target);
      break;
    } catch (error) {
      if (attempt >= 20 || !['EBUSY', 'EPERM', 'EACCES'].includes((error as NodeJS.ErrnoException).code ?? '')) throw new Error(`No se pudo copiar Minigit.exe a ${target}: ${(error as Error).message}`);
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  console.log(`Minigit.exe instalado en ${target}`);
}

// Cada paso por separado: si uno falla (por ejemplo, el icono), los demás se hacen igual y se dice cuál falló.
async function install(): Promise<void> {
  await mkdir(dataDir, { recursive: true });
  if (SEA && process.platform === 'win32') await installExe();
  const problems: string[] = [];
  const step = async (what: string, work: () => Promise<unknown>) => {
    try {
      await work();
    } catch (error) {
      problems.push(`${what}: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  await writeLauncher();
  if (process.platform === 'win32') {
    await step('icono', writeIcon);
    await step('acceso directo en el menú Inicio', async () => {
      await windowsShortcut({ file: startMenuShortcut(), target: WSCRIPT, args: `"${launcher}"`, icon: ICON, workdir: dataDir });
      console.log(`Acceso directo en el menú Inicio: ${startMenuShortcut()}`);
    });
    await step('acceso directo en el escritorio', async () => console.log(`Acceso directo en el escritorio: ${await desktopShortcut()}`));
    // Windows guarda los iconos en caché: sin esto, un acceso directo rehecho puede seguir con el icono de antes.
    await new Promise((r) => execFile(path.join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'ie4uinit.exe'), ['-show'], { windowsHide: true, timeout: 20_000 }, r));
  }
  await step('arranque al iniciar sesión', () => systemAutostart(startArgv()).enable());
  for (const p of problems) console.error(`No se pudo crear ${p}`);
  console.log(problems.length ? 'Instalado con avisos (arriba).' : 'Instalado: Minigit arrancará al iniciar sesión. Ábrelo desde el menú Inicio (o con "npm run desktop").');
}

async function uninstall(): Promise<void> {
  await systemAutostart(startArgv()).disable();
  if (process.platform === 'win32') {
    await rm(startMenuShortcut(), { force: true });
    const desktop = await windowsDesktopFolder().catch(() => null);
    if (desktop) await rm(path.join(desktop, 'Minigit.lnk'), { force: true });
  }
  await rm(launcher, { force: true });
  const port = await alreadyRunning();
  if (port) {
    await fetch(`http://127.0.0.1:${port}/api/desktop/quit`, { method: 'POST', headers: { Authorization: `Bearer ${await readToken()}`, Origin: `http://127.0.0.1:${port}` } }).catch(() => undefined);
  }
  console.log(`Quitado. Tus datos siguen en ${dataDir} (bórrala si ya no los quieres).`);
}

// Abre la app sin ventana de consola, por el mismo lanzador que el arranque al iniciar sesión.
async function relaunchHidden(): Promise<void> {
  await mkdir(dataDir, { recursive: true });
  await writeLauncher();
  spawn(WSCRIPT, [launcher, ...(background ? ['--background'] : [])], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
}

async function main(): Promise<void> {
  if (args.has('--version')) return void console.log(VERSION);
  // El .exe abierto con doble clic tiene una consola a la vista: se vuelve a lanzar sin ella.
  if (SEA && process.platform === 'win32' && !hidden && !ACTIONS.some((a) => args.has(a))) return relaunchHidden();
  if (args.has('--uninstall')) return uninstall();
  if (args.has('--shortcut') && !args.has('--install')) {
    console.log(`Acceso directo en el escritorio: ${await desktopShortcut()}`);
    return;
  }
  if (args.has('--install')) {
    await install();
    // Con el .exe, la app que queda en marcha es la instalada.
    if (SEA && process.platform === 'win32') return relaunchHidden();
  }

  // Solo una app por carpeta de datos: si ya hay una, se le pide que abra su ventana.
  const existing = await alreadyRunning();
  if (existing) {
    if (!background && !NO_BROWSER) await askToOpen(existing);
    return;
  }

  await mkdir(dataDir, { recursive: true });
  let lock: { release: () => void };
  try {
    lock = await acquireDataLock(dataDir, { waitMs: 3000 });
  } catch (error) {
    // Otra app arrancó a la vez y todavía no contesta: se espera a que lo haga.
    const other = await waitForRunning(60_000);
    if (other) {
      if (!background && !NO_BROWSER) await askToOpen(other);
      return;
    }
    throw error;
  }

  // El mismo puerto que la vez anterior si está libre (una pestaña que quedó abierta sigue valiendo).
  // MINIGIT_DESKTOP_PORT: el primer puerto a probar (para las pruebas, que arrancan varias apps a la vez).
  const firstPort = Number(process.env['MINIGIT_DESKTOP_PORT']) || DEFAULT_DESKTOP_PORT;
  const port = await freePort((await readRunning(dataDir))?.port ?? firstPort).catch(() => freePort());
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    MINIGIT_HOST: '127.0.0.1',
    MINIGIT_PORT: String(port),
    MINIGIT_DATA_DIR: dataDir,
    // Sin webhooks: los cambios hechos en las plataformas se ven consultándolas.
    MINIGIT_POLL_MINUTES: process.env['MINIGIT_POLL_MINUTES'] ?? '2',
  };
  // Lo de un servidor no aplica aquí: nada de direcciones públicas ni token fijo.
  for (const key of ['MINIGIT_URL', 'MINIGIT_PUBLIC_URL', 'RENDER_EXTERNAL_URL', 'RENDER_EXTERNAL_HOSTNAME', 'MINIGIT_API_TOKEN', 'MINIGIT_TRUST_PROXY', 'MINIGIT_ALLOWED_HOSTS']) delete env[key];
  const config = loadConfig(env, dataDir);
  for (const warning of checkTools().warnings) logger.warn(`Aviso: ${warning}`, { event: 'tools' });

  const secrets = await loadSecrets(config);
  known.push(secrets.apiToken, secrets.hookToken);
  const vaultDir = path.join(dataDir, 'secrets');
  const opened = await StoredConnectorSetup.open({ store: new CredentialVault(vaultDir, systemKeyStores(vaultDir)), env: process.env });

  let tray: Tray | null = null;
  let instance: MinigitInstance | null = null;
  let scheduler: ReturnType<typeof reconcileScheduler> | null = null;
  let stopping = false;
  const stop = (code = 0): void => {
    if (stopping) return;
    stopping = true;
    logger.info('Saliendo', { event: 'stopping' });
    tray?.close();
    // Si algo no termina, se sale igualmente.
    setTimeout(() => process.exit(code), 10_000).unref();
    void (async () => {
      await scheduler?.stop().catch(() => undefined);
      if (instance) {
        instance.server.closeAllConnections?.();
        await new Promise((r) => instance!.server.close(r));
        instance.close();
      }
      await clearRunning(dataDir).catch(() => undefined);
      lock.release();
      process.exit(code);
    })();
  };
  process.once('SIGINT', () => stop(0));
  process.once('SIGTERM', () => stop(0));

  const openWindow = async () => {
    if (!instance) return;
    if (NO_BROWSER) return void logger.info('Ventana pedida (sin navegador en este modo)', { event: 'desktop_open' });
    // En su propia ventana de aplicación (o, si no se puede, en el navegador).
    const how = await openAppWindow(`http://127.0.0.1:${port}/entrar?codigo=${instance.auth.loginCode()}`, path.join(dataDir, 'ventana'));
    if (how === 'browser') logger.info('Sin Edge ni Chrome: Minigit se abre en el navegador', { event: 'desktop_open' });
  };
  const autostart = systemAutostart(startArgv());
  // Versiones nuevas: el .exe descargado se instala con --install (que cierra esta app y abre la nueva).
  const updater = new Updater({
    current: VERSION,
    latestUrl: PACKAGE.updates,
    downloadDir: path.join(dataDir, 'actualizacion'),
    selfInstall: SEA && process.platform === 'win32',
    runInstaller: (exe) => spawn(exe, ['--install'], { detached: true, stdio: 'ignore', windowsHide: true }).unref(),
  });
  void updater.cleanup();
  instance = createMinigit({
    config,
    secrets,
    connectors: opened.connectors,
    logger,
    connectorSetup: opened.setup,
    sessionTtlMs: SESSION_TTL_MS,
    notifiers: [new DesktopNotifier((title, text) => tray?.notify(title, text) ?? Promise.resolve())],
    desktop: {
      autostart: () => autostart.enabled(),
      setAutostart: async (enabled) => {
        if (enabled) await writeLauncher();
        await (enabled ? autostart.enable() : autostart.disable());
      },
      openWindow,
      openLink: (url) => (NO_BROWSER ? Promise.resolve(void logger.info('Enlace pedido (sin navegador en este modo)', { event: 'desktop_link' })) : openExternal(url)),
      quit: () => stop(0),
      update: () => updater.status(),
      checkUpdate: () => updater.check(),
      installUpdate: async () => {
        const status = await updater.install();
        logger.info(`Instalando la versión ${status.available}`, { event: 'update_install' });
        return status;
      },
    },
  });
  const { app, server } = instance;
  registry = instance.connectors;
  const problem = (await app.accountSetup.get()).problem;
  if (problem) logger.warn(`Credenciales guardadas: ${problem}`, { event: 'vault' });

  // Si está activado el arranque al iniciar sesión, se rehace con las rutas de ahora (Node o el proyecto
  // pueden haberse movido o actualizado desde que se instaló).
  if (await autostart.enabled().catch(() => false)) {
    await writeLauncher().catch(() => undefined);
    await autostart.enable().catch((error) => logger.warn('No se pudo actualizar el arranque al iniciar sesión', { event: 'autostart', error }));
  }

  const { recovered } = await app.recoverInterrupted.execute();
  if (recovered.length) logger.warn(`Recuperados tras una parada a mitad de una operación: ${recovered.join(', ')}`, { event: 'recovered' });
  scheduler = reconcileScheduler(app, config, logger);

  await new Promise<void>((resolve, reject) => {
    server.once('error', (error: NodeJS.ErrnoException) =>
      reject(new Error(error.code === 'EADDRINUSE' ? `el puerto ${port} se ha ocupado al arrancar; vuelve a abrir Minigit.` : error.message)),
    );
    server.listen(port, '127.0.0.1', resolve);
  });
  server.on('error', (error) => logger.error('Error del servidor', { event: 'internal_error', error }));
  await writeRunning(dataDir, { port, pid: process.pid });
  logger.info(`Minigit de escritorio en http://127.0.0.1:${port} (datos en ${dataDir})`, { event: 'started', port, dataDir });
  scheduler.start();

  tray = startTray({
    script: TRAY_SCRIPT,
    messages: path.join(dataDir, 'tray.msg'),
    onCommand: (command) => {
      if (command === 'open') void openWindow().catch((error) => logger.error('No se pudo abrir el navegador', { event: 'desktop_open', error }));
      if (command === 'sync') void app.reconcile.execute({ pollPlatforms: true }).catch((error) => logger.error('La puesta al día falló', { event: 'reconcile_failed', error }));
      if (command === 'quit') stop(0);
    },
    onError: (error) => logger.warn('El icono de la bandeja no está disponible; Minigit sigue funcionando.', { event: 'tray', error }),
    // En las pruebas (sin navegador), sin icono ni avisos a la vista.
    silent: NO_BROWSER,
  });
  if (!background) await openWindow().catch((error) => logger.error('No se pudo abrir el navegador', { event: 'desktop_open', error }));

  // Al poco de arrancar y luego una vez al día: si hay versión nueva, se avisa en la bandeja (una vez por versión).
  // En las pruebas (sin navegador) no se sale a internet.
  if (!NO_BROWSER) {
    let told: string | null = null;
    const checkUpdates = async () => {
      const s = await updater.check();
      if (s.error) logger.info(s.error, { event: 'update_check' });
      if (s.available && s.available !== told) {
        told = s.available;
        logger.info(`Hay una versión nueva: ${s.available}`, { event: 'update_available' });
        await tray?.notify('Minigit', `Hay una versión nueva (${s.available}). Ábrela para actualizar.`).catch(() => undefined);
      }
    };
    setTimeout(() => void checkUpdates(), 20_000).unref();
    setInterval(() => void checkUpdates(), 24 * 60 * 60_000).unref();
  }

  process.on('unhandledRejection', (error) => logger.error('Promesa rechazada sin tratar', { event: 'internal_error', error }));
  process.on('uncaughtException', (error) => {
    logger.error('Error inesperado: Minigit se cierra', { event: 'internal_error', error });
    stop(1);
  });
}

main().catch((error) => fail(error instanceof Error ? error.message : String(error)));
