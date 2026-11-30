// App de escritorio: Minigit en este equipo, en segundo plano, con un icono en la bandeja (Windows) y su
// interfaz en el navegador. Sin servidor en internet: cada equipo tiene su Minigit, y las plataformas son lo
// que comparten. Sin webhooks (no hay dirección pública): consulta las plataformas cada pocos minutos.
//
//   node src/desktop.ts               arranca (o, si ya está en marcha, abre su ventana)
//   node src/desktop.ts --background  arranca sin abrir el navegador (al iniciar sesión)
//   node src/desktop.ts --install     acceso directo en el menú Inicio y arranque al iniciar sesión
//   node src/desktop.ts --uninstall   quita ambos y para la app (los datos se quedan)
import { existsSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { createMinigit } from './bootstrap.ts';
import { reconcileScheduler } from './runtime.ts';
import { loadConfig } from './infrastructure/config/config.ts';
import { acquireDataLock } from './infrastructure/config/data-lock.ts';
import {
  clearRunning,
  desktopDataDir,
  freePort,
  openInBrowser,
  pngToIco,
  readRunning,
  startMenuShortcut,
  systemAutostart,
  windowsLauncher,
  windowsShortcut,
  writeRunning,
} from './infrastructure/config/desktop.ts';
import { fileLogWriter } from './infrastructure/config/log-file.ts';
import { createLogger, type Logger } from './infrastructure/config/logger.ts';
import { loadSecrets } from './infrastructure/config/secrets.ts';
import { checkTools } from './infrastructure/config/tools.ts';
import { startTray, type Tray } from './infrastructure/in/tray/tray.ts';
import type { ConnectorRegistry } from './infrastructure/out/connectors/connector-registry.ts';
import { StoredConnectorSetup } from './infrastructure/out/connectors/setup.ts';
import { DesktopNotifier } from './infrastructure/out/notify/desktop-notifier.ts';
import { CredentialVault, systemKeyStores } from './infrastructure/out/vault/vault.ts';

const SCRIPT = fileURLToPath(import.meta.url);
const TRAY_SCRIPT = fileURLToPath(new URL('./infrastructure/in/tray/windows-tray.ps1', import.meta.url));
const args = new Set(process.argv.slice(2));
const background = args.has('--background');
const dataDir = desktopDataDir();
// Programa y argumentos para arrancar sin ventana (lo que se ejecuta al iniciar sesión).
const launcher = path.join(dataDir, 'minigit.vbs');
const startArgv = process.platform === 'win32' ? ['wscript.exe', launcher, '--background'] : [process.execPath, SCRIPT, '--background'];

const logFile = path.join(dataDir, 'minigit.log');
const toFile = fileLogWriter(logFile);
const known: string[] = [];
let registry: ConnectorRegistry | null = null;
const logger: Logger = createLogger({
  format: 'text',
  level: 'info',
  secrets: () => [...known, ...(registry?.secrets() ?? [])],
  write: (line, level) => {
    toFile(line);
    if (process.stdout.isTTY) (level === 'error' || level === 'warn' ? process.stderr : process.stdout).write(`${line}\n`);
  },
});

function fail(message: string): never {
  logger.error(`Minigit no arranca: ${message}`, { event: 'desktop_failed' });
  if (!process.stdout.isTTY && process.platform === 'win32') {
    // Sin consola nadie vería el error: se muestra en una ventana.
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', "Add-Type -AssemblyName PresentationFramework; [void][System.Windows.MessageBox]::Show($env:MG_MSG, 'Minigit')"],
      { windowsHide: true, env: { ...process.env, MG_MSG: `Minigit no arranca: ${message}\n\nRegistro: ${logFile}` } },
      () => process.exit(1),
    );
    setTimeout(() => process.exit(1), 60_000).unref();
  } else {
    console.error(`Minigit no arranca: ${message}`);
    process.exit(1);
  }
  throw new Error(message);
}

// Si ya hay un Minigit de escritorio en marcha con esta carpeta de datos: su puerto (y si contesta).
async function alreadyRunning(): Promise<number | null> {
  const running = await readRunning(dataDir);
  if (!running || running.pid === process.pid) return null;
  try {
    const res = await fetch(`http://127.0.0.1:${running.port}/healthz`, { signal: AbortSignal.timeout(2000) });
    return res.ok ? running.port : null;
  } catch {
    return null;
  }
}

async function askToOpen(port: number): Promise<void> {
  const token = (await readFile(path.join(dataDir, 'secrets', 'api-token'), 'utf8')).trim();
  const res = await fetch(`http://127.0.0.1:${port}/api/desktop/open`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, Origin: `http://127.0.0.1:${port}` },
    signal: AbortSignal.timeout(5000),
  });
  if (!res.ok) throw new Error(`la app en marcha no abrió la ventana (${res.status}).`);
}

async function install(): Promise<void> {
  await mkdir(dataDir, { recursive: true });
  const autostart = systemAutostart(startArgv);
  if (process.platform === 'win32') {
    await writeFile(launcher, windowsLauncher(process.execPath, SCRIPT), 'utf8');
    const png = path.join(tmpdir(), `minigit-icono-${process.pid}.png`);
    const icon = path.join(dataDir, 'minigit.ico');
    await new Promise<void>((resolve, reject) =>
      execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', TRAY_SCRIPT, '-ExportIcon', png], { windowsHide: true, timeout: 30_000 }, (error, _o, stderr) =>
        error ? reject(new Error(`no se pudo dibujar el icono: ${String(stderr).trim()}`)) : resolve(),
      ),
    );
    await writeFile(icon, pngToIco(await readFile(png)));
    await rm(png, { force: true });
    await windowsShortcut({ file: startMenuShortcut(), target: path.join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'wscript.exe'), args: `"${launcher}"`, icon, workdir: dataDir });
    console.log(`Acceso directo: ${startMenuShortcut()}`);
  }
  await autostart.enable();
  console.log('Minigit arrancará al iniciar sesión. Ábrelo desde el menú Inicio (o con "npm run desktop").');
}

async function uninstall(): Promise<void> {
  await systemAutostart(startArgv).disable();
  if (process.platform === 'win32') await rm(startMenuShortcut(), { force: true });
  await rm(launcher, { force: true });
  const port = await alreadyRunning();
  if (port) {
    const token = (await readFile(path.join(dataDir, 'secrets', 'api-token'), 'utf8')).trim();
    await fetch(`http://127.0.0.1:${port}/api/desktop/quit`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, Origin: `http://127.0.0.1:${port}` } }).catch(() => undefined);
  }
  console.log(`Quitado. Tus datos siguen en ${dataDir} (bórrala si ya no los quieres).`);
}

async function main(): Promise<void> {
  if (args.has('--install')) await install();
  if (args.has('--uninstall')) return uninstall();

  // Solo una app por equipo: si ya hay una, se le pide que abra su ventana.
  const existing = await alreadyRunning();
  if (existing) {
    if (!background) await askToOpen(existing);
    return;
  }

  const port = await freePort();
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    MINIGIT_HOST: '127.0.0.1',
    MINIGIT_PORT: String(port),
    MINIGIT_DATA_DIR: dataDir,
    // Sin webhooks: los cambios hechos en las plataformas se ven consultándolas.
    MINIGIT_POLL_MINUTES: process.env['MINIGIT_POLL_MINUTES'] ?? '2',
  };
  // Lo de un servidor no aplica aquí: nada de direcciones públicas ni token fijo.
  for (const key of ['MINIGIT_URL', 'MINIGIT_PUBLIC_URL', 'RENDER_EXTERNAL_URL', 'MINIGIT_API_TOKEN', 'MINIGIT_TRUST_PROXY']) delete env[key];
  const config = loadConfig(env, dataDir);

  for (const warning of checkTools().warnings) logger.warn(`Aviso: ${warning}`, { event: 'tools' });

  let lock: { release: () => void };
  try {
    lock = await acquireDataLock(dataDir, { waitMs: 3000 });
  } catch (error) {
    // Otra app arrancó a la vez: si ya contesta, se le pide la ventana.
    const other = await alreadyRunning();
    if (other) {
      if (!background) await askToOpen(other);
      return;
    }
    throw error;
  }

  const secrets = await loadSecrets(config);
  known.push(secrets.apiToken, secrets.hookToken);
  const vault = new CredentialVault(path.join(dataDir, 'secrets'), systemKeyStores(path.join(dataDir, 'secrets')));
  const opened = await StoredConnectorSetup.open({ store: vault, env: process.env });

  let tray: Tray | null = null;
  let stopping = false;
  const stop = (code = 0): void => {
    if (stopping) return;
    stopping = true;
    logger.info('Saliendo', { event: 'stopping' });
    tray?.close();
    void scheduler
      .stop()
      .catch(() => undefined)
      .finally(() => {
        server.close();
        instance.close();
        void clearRunning(dataDir).finally(() => {
          lock.release();
          process.exit(code);
        });
      });
    // Si algo no termina, se sale igualmente.
    setTimeout(() => process.exit(code), 10_000).unref();
  };

  const openWindow = () => openInBrowser(`http://127.0.0.1:${port}/entrar?codigo=${instance.auth.loginCode()}`);
  const autostart = systemAutostart(startArgv);
  const instance = createMinigit({
    config,
    secrets,
    connectors: opened.connectors,
    logger,
    connectorSetup: opened.setup,
    notifiers: [new DesktopNotifier((title, text) => tray?.notify(title, text) ?? Promise.resolve())],
    desktop: {
      autostart: () => autostart.enabled(),
      setAutostart: async (enabled) => {
        if (enabled && process.platform === 'win32' && !existsSync(launcher)) await writeFile(launcher, windowsLauncher(process.execPath, SCRIPT), 'utf8');
        await (enabled ? autostart.enable() : autostart.disable());
      },
      openWindow,
      quit: () => stop(0),
    },
  });
  const { app, server } = instance;
  registry = instance.connectors;
  if ((await app.accountSetup.get()).problem) logger.warn('Las credenciales guardadas no se pudieron usar: revísalas en Cuentas.', { event: 'vault' });

  const { recovered } = await app.recoverInterrupted.execute();
  if (recovered.length) logger.warn(`Recuperados tras una parada a mitad de una operación: ${recovered.join(', ')}`, { event: 'recovered' });
  const scheduler = reconcileScheduler(app, config, logger);

  server.on('error', (error: NodeJS.ErrnoException) => fail(error.code === 'EADDRINUSE' ? `el puerto ${port} se ha ocupado al arrancar; vuelve a abrir Minigit.` : error.message));
  await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
  await writeRunning(dataDir, { port, pid: process.pid });
  logger.info(`Minigit de escritorio en http://127.0.0.1:${port} (datos en ${dataDir})`, { event: 'started', port, dataDir });
  scheduler.start();

  tray = startTray({
    messages: path.join(dataDir, 'tray.msg'),
    onCommand: (command) => {
      if (command === 'open') void openWindow().catch((error) => logger.error('No se pudo abrir el navegador', { event: 'desktop_open', error }));
      if (command === 'sync') void app.reconcile.execute({ pollPlatforms: true }).catch((error) => logger.error('La puesta al día falló', { event: 'reconcile_failed', error }));
      if (command === 'quit') stop(0);
    },
    onError: (error) => logger.warn('El icono de la bandeja no está disponible; Minigit sigue funcionando.', { event: 'tray', error }),
  });
  if (!background) await openWindow().catch((error) => logger.error('No se pudo abrir el navegador', { event: 'desktop_open', error }));

  process.once('SIGINT', () => stop(0));
  process.once('SIGTERM', () => stop(0));
  process.on('unhandledRejection', (error) => logger.error('Promesa rechazada sin tratar', { event: 'internal_error', error }));
  process.on('uncaughtException', (error) => {
    logger.error('Error inesperado: Minigit se cierra', { event: 'internal_error', error });
    stop(1);
  });
}

main().catch((error) => fail(error instanceof Error ? error.message : String(error)));
