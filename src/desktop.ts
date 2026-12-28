// App de escritorio: Minigit en este equipo, en segundo plano, con un icono en la bandeja (Windows) y su
// interfaz en el navegador. Sin servidor en internet: cada equipo tiene su Minigit, y las plataformas son lo
// que comparten. Consulta las plataformas cada pocos minutos para ver los cambios hechos directamente en ellas.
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
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
import { isSea } from 'node:sea';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createMinigit, type MinigitInstance } from './bootstrap.ts';
import { reconcileScheduler } from './runtime.ts';
import { loadConfig } from './infrastructure/config/config.ts';
import { acquireDataLock } from './infrastructure/config/data-lock.ts';
import {
  clearRunning,
  DEB_EXE,
  DEFAULT_DESKTOP_PORT,
  desktopDataDir,
  freePort,
  installDeb,
  installedExePath,
  linuxWindow,
  openAppWindow,
  openExternal,
  readRunning,
  reopenAfterExit,
  systemAutostart,
  writeRunning,
} from './infrastructure/config/desktop.ts';
import { fileLogWriter } from './infrastructure/config/log-file.ts';
import { createLogger, type Logger } from './infrastructure/config/logger.ts';
import { loadSecrets } from './infrastructure/config/secrets.ts';
import { checkTools } from './infrastructure/config/tools.ts';
import { desktopInstaller } from './infrastructure/config/desktop-install.ts';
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
  if (!process.stdout.isTTY && process.platform === 'linux' && !NO_DIALOG) {
    spawn('notify-send', ['--app-name=Minigit', '--icon=minigit', '--', 'Minigit no arranca', message], { detached: true, stdio: 'ignore' })
      .once('error', () => undefined)
      .unref();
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

async function runningVersion(port: number): Promise<string | null> {
  const res = await fetch(`http://127.0.0.1:${port}/api/info`, { headers: { Authorization: `Bearer ${await readToken()}` }, signal: AbortSignal.timeout(5000) });
  return res.ok ? ((await res.json()) as { version?: string }).version ?? null : null;
}

async function askToQuit(port: number): Promise<void> {
  await fetch(`http://127.0.0.1:${port}/api/desktop/quit`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${await readToken()}`, Origin: `http://127.0.0.1:${port}` },
    signal: AbortSignal.timeout(5000),
  }).catch(() => undefined);
}

const installer = desktopInstaller({ dataDir, launcher, sea: SEA, trayScript: TRAY_SCRIPT, appCommand, startArgv, alreadyRunning, readToken });

async function main(): Promise<void> {
  if (args.has('--version')) return void console.log(VERSION);
  // El .exe abierto con doble clic tiene una consola a la vista: se vuelve a lanzar sin ella.
  if (SEA && process.platform === 'win32' && !hidden && !ACTIONS.some((a) => args.has(a))) return installer.relaunch(background);
  if (args.has('--uninstall')) return installer.uninstall();
  if (args.has('--shortcut') && !args.has('--install')) {
    console.log(`Acceso directo en el escritorio: ${await installer.desktopShortcut()}`);
    return;
  }
  if (args.has('--install')) {
    await installer.install();
    // Con el .exe, la app que queda en marcha es la instalada.
    if (SEA && process.platform === 'win32') return installer.relaunch(background);
  }

  // Solo una app por carpeta de datos: si ya hay una, se le pide que abra su ventana.
  let existing = await alreadyRunning();
  // Linux: apt cambia el programa con la app en marcha. La que sigue abierta es la versión anterior: se cierra y
  // sigue esta.
  if (existing && SEA && process.platform === 'linux' && (await runningVersion(existing)) !== VERSION) {
    await askToQuit(existing);
    for (let i = 0; i < 60 && existing; i++) {
      await new Promise((r) => setTimeout(r, 250));
      existing = await alreadyRunning();
    }
  }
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
    // Los cambios hechos directamente en las plataformas se ven consultándolas.
    MINIGIT_POLL_MINUTES: process.env['MINIGIT_POLL_MINUTES'] ?? '2',
  };
  // La app decide su dirección, su token y a qué nombres responde: nada de eso se toma del entorno.
  for (const key of ['MINIGIT_URL', 'MINIGIT_API_TOKEN', 'MINIGIT_ALLOWED_HOSTS']) delete env[key];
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
    const url = `http://127.0.0.1:${port}/entrar?codigo=${instance.auth.loginCode()}`;
    if (tray?.open?.(url)) return;
    const how = await openAppWindow(url, path.join(dataDir, 'ventana'));
    if (how === 'browser') logger.info('Sin Edge ni Chrome: Minigit se abre en el navegador', { event: 'desktop_open' });
  };
  const autostart = systemAutostart(startArgv());
  // Versiones nuevas: el .exe descargado se instala con --install (que cierra esta app y abre la nueva).
  const updater = new Updater({
    current: VERSION,
    latestUrl: PACKAGE.updates,
    downloadDir: path.join(dataDir, 'actualizacion'),
    selfInstall: SEA && (process.platform === 'win32' || (process.platform === 'linux' && process.execPath === DEB_EXE)),
    ...(process.platform === 'linux' ? { installTimeoutMs: 15 * 60_000 } : {}),
    runInstaller: (file) => {
      if (process.platform !== 'linux') return void spawn(file, ['--install'], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
      // El .deb nuevo se instala con esta app en marcha; después se sale y se abre la nueva.
      return installDeb(file).then(() => {
        reopenAfterExit([`--data-dir=${dataDir}`]);
        stop(0);
      });
    },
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
        if (enabled) await installer.writeLauncher();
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
    await installer.writeLauncher().catch(() => undefined);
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

  const windowFile = process.platform === 'linux' ? linuxWindow(fileURLToPath(new URL('..', import.meta.url))) : null;
  tray = startTray({
    ...(windowFile ? { window: { file: windowFile, profile: path.join(dataDir, 'ventana-gtk') } } : {}),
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
