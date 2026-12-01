import { execFile, spawn } from 'node:child_process';
import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  installedExePath,
  pngToIco,
  startMenuShortcut,
  systemAutostart,
  windowsDesktopFolder,
  windowsLauncher,
  windowsLauncherFile,
  windowsShortcut,
} from './desktop.ts';

// Instalar, actualizar y quitar la app de escritorio: el .exe en su carpeta de programas, el lanzador sin consola,
// el icono, los accesos directos (menú Inicio y escritorio) y el arranque al iniciar sesión.
export interface InstallContext {
  readonly dataDir: string;
  // Archivo del lanzador (minigit.vbs en Windows).
  readonly launcher: string;
  // Esta app es el .exe (con Node y el código, no hay nada que copiar).
  readonly sea: boolean;
  // El script de la bandeja, que también dibuja el icono.
  readonly trayScript: string;
  // Cómo se arranca la app y cómo se arranca al iniciar sesión.
  readonly appCommand: () => string[];
  readonly startArgv: () => string[];
  // El puerto de la app en marcha con esta carpeta de datos (o null) y su token.
  readonly alreadyRunning: () => Promise<number | null>;
  readonly readToken: () => Promise<string>;
}

export function desktopInstaller(c: InstallContext) {
  const { dataDir, launcher } = c;
  const WSCRIPT = path.join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'wscript.exe');
  const ICON = path.join(dataDir, 'minigit.ico');

  // Pide a la app en marcha que se cierre (para sustituir su .exe o al desinstalar).
  const askToQuit = async (port: number): Promise<void> => {
    await fetch(`http://127.0.0.1:${port}/api/desktop/quit`, { method: 'POST', headers: { Authorization: `Bearer ${await c.readToken()}`, Origin: `http://127.0.0.1:${port}` } }).catch(() => undefined);
  };

  async function writeLauncher(): Promise<void> {
    if (process.platform === 'win32') await writeFile(launcher, windowsLauncherFile(windowsLauncher(c.appCommand(), dataDir)));
  }


  // El icono de los accesos directos (lo dibuja el mismo script que el de la bandeja).
  async function writeIcon(): Promise<void> {
    const png = path.join(tmpdir(), `minigit-icono-${process.pid}.png`);
    await new Promise<void>((resolve, reject) =>
      execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', c.trayScript, '-ExportIcon', png], { windowsHide: true, timeout: 30_000 }, (error, _o, stderr) =>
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
    const port = await c.alreadyRunning();
    if (port) {
      await askToQuit(port);
      for (let i = 0; i < 40 && (await c.alreadyRunning()); i++) await new Promise((r) => setTimeout(r, 500));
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
    if (c.sea && process.platform === 'win32') await installExe();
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
    await step('arranque al iniciar sesión', () => systemAutostart(c.startArgv()).enable());
    for (const p of problems) console.error(`No se pudo crear ${p}`);
    console.log(problems.length ? 'Instalado con avisos (arriba).' : 'Instalado: Minigit arrancará al iniciar sesión. Ábrelo desde el menú Inicio (o con "npm run desktop").');
  }

  async function uninstall(): Promise<void> {
    await systemAutostart(c.startArgv()).disable();
    if (process.platform === 'win32') {
      await rm(startMenuShortcut(), { force: true });
      const desktop = await windowsDesktopFolder().catch(() => null);
      if (desktop) await rm(path.join(desktop, 'Minigit.lnk'), { force: true });
    }
    await rm(launcher, { force: true });
    const port = await c.alreadyRunning();
    if (port) {
      await askToQuit(port);
    }
    console.log(`Quitado. Tus datos siguen en ${dataDir} (bórrala si ya no los quieres).`);
  }

  // Abre la app sin ventana de consola, por el mismo lanzador que el arranque al iniciar sesión.
  async function relaunch(background: boolean): Promise<void> {
    await mkdir(dataDir, { recursive: true });
    await writeLauncher();
    spawn(WSCRIPT, [launcher, ...(background ? ['--background'] : [])], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
  }

  return { writeLauncher, desktopShortcut, install, uninstall, relaunch };
}
