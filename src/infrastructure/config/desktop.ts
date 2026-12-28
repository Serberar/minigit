import { execFile, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { homedir } from 'node:os';
import path from 'node:path';

// Lo que necesita la app de escritorio del sistema: dónde guardar los datos, qué puerto usar, abrir el
// navegador y arrancar al iniciar sesión. Sin dependencias: lo que trae cada sistema.

export const DEFAULT_DESKTOP_PORT = 7171;
const PORT_TRIES = 20;

// Carpeta de datos de la app (los repositorios pueden ocupar mucho: en Windows, la local, no la itinerante).
// --data-dir=<carpeta> manda sobre MINIGIT_DATA_DIR: así el arranque al iniciar sesión usa la misma carpeta
// que se eligió al instalar, aunque entonces no esté definida la variable.
export function desktopDataDir(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform, home: string = homedir(), argv: readonly string[] = []): string {
  const arg = argv.find((a) => a.startsWith('--data-dir='))?.slice('--data-dir='.length).trim();
  if (arg) return path.resolve(arg);
  const custom = env['MINIGIT_DATA_DIR']?.trim();
  if (custom) return path.resolve(custom);
  if (platform === 'win32') return path.join(env['LOCALAPPDATA']?.trim() || path.join(home, 'AppData', 'Local'), 'Minigit');
  if (platform === 'darwin') return path.join(home, 'Library', 'Application Support', 'Minigit');
  return path.join(env['XDG_DATA_HOME']?.trim() || path.join(home, '.local', 'share'), 'minigit');
}

// El primer puerto libre en este equipo a partir de `first`.
export async function freePort(first: number = DEFAULT_DESKTOP_PORT, host = '127.0.0.1', tries = PORT_TRIES): Promise<number> {
  for (let port = first; port < first + tries; port++) {
    const free = await new Promise<boolean>((resolve) => {
      const probe = createServer();
      probe.once('error', () => resolve(false));
      probe.listen(port, host, () => probe.close(() => resolve(true)));
    });
    if (free) return port;
  }
  throw new Error(`No hay ningún puerto libre entre ${first} y ${first + tries - 1}.`);
}

// La instancia en marcha: puerto y proceso. Así una segunda apertura le pide que abra la ventana.
export interface RunningInfo {
  readonly port: number;
  readonly pid: number;
}

export async function writeRunning(dataDir: string, info: RunningInfo): Promise<void> {
  await writeFile(path.join(dataDir, 'desktop.json'), JSON.stringify(info), { mode: 0o600 });
}

export async function readRunning(dataDir: string): Promise<RunningInfo | null> {
  try {
    const data = JSON.parse(await readFile(path.join(dataDir, 'desktop.json'), 'utf8')) as Partial<RunningInfo>;
    if (!Number.isInteger(data.port) || !Number.isInteger(data.pid) || data.port! < 1024 || data.port! > 65535 || data.pid! <= 0) return null;
    return { port: data.port!, pid: data.pid! };
  } catch {
    return null;
  }
}

export async function clearRunning(dataDir: string): Promise<void> {
  await rm(path.join(dataDir, 'desktop.json'), { force: true });
}

// Abre una dirección http(s) de este equipo en el navegador por defecto. Solo direcciones de 127.0.0.1: nunca
// se pasa nada que el sistema pudiera interpretar como una orden.
// Una página https cualquiera, sin comillas ni espacios (se abre con el navegador de siempre, sin shell).
const EXTERNAL_URL = /^https:\/\/[A-Za-z0-9.-]+(:\d{1,5})?(\/[A-Za-z0-9\/_.~%:@!$&'()*+,;=?#-]*)?$/;

export function openExternal(url: string, platform: NodeJS.Platform = process.platform): Promise<void> {
  if (!EXTERNAL_URL.test(url)) return Promise.reject(new Error(`Dirección no permitida: ${url}`));
  const [cmd, args] =
    platform === 'win32' ? ['rundll32.exe', ['url.dll,FileProtocolHandler', url]] : platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { detached: true, stdio: 'ignore', windowsHide: true });
    child.once('error', reject);
    child.once('spawn', () => {
      child.unref();
      resolve();
    });
  });
}

const LOCAL_URL = /^http:\/\/127\.0\.0\.1:\d{1,5}\/[A-Za-z0-9/_.?=&#-]*$/;

export function openInBrowser(url: string, platform: NodeJS.Platform = process.platform): Promise<void> {
  if (!LOCAL_URL.test(url)) return Promise.reject(new Error(`Dirección no permitida: ${url}`));
  const [cmd, args] =
    platform === 'win32' ? ['rundll32.exe', ['url.dll,FileProtocolHandler', url]] : platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { detached: true, stdio: 'ignore', windowsHide: true });
    child.once('error', reject);
    child.once('spawn', () => {
      child.unref();
      resolve();
    });
  });
}

// Arranque al iniciar sesión. `command` es lo que se ejecuta (la app, sin ventana).
export interface Autostart {
  enabled(): Promise<boolean>;
  enable(): Promise<void>;
  disable(): Promise<void>;
}

function run(cmd: string, args: readonly string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) =>
    execFile(cmd, args, { timeout: 20_000, windowsHide: true }, (error, stdout, stderr) =>
      resolve({ code: error ? (typeof error.code === 'number' ? error.code : 1) : 0, stdout: String(stdout), stderr: String(stderr || (error && !error.code ? error.message : '')) }),
    ),
  );
}

// Windows: un valor en HKCU\...\Run (del usuario, sin permisos de administrador). `key` se puede cambiar para pruebas.
export class WindowsAutostart implements Autostart {
  readonly #key: string;
  readonly #name: string;
  readonly #command: string;

  constructor(command: string, options: { key?: string; name?: string } = {}) {
    this.#command = command;
    this.#key = options.key ?? 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
    this.#name = options.name ?? 'Minigit';
  }

  async enabled(): Promise<boolean> {
    const r = await run('reg.exe', ['query', this.#key, '/v', this.#name]);
    return r.code === 0 && r.stdout.includes(this.#name);
  }

  async enable(): Promise<void> {
    const r = await run('reg.exe', ['add', this.#key, '/v', this.#name, '/t', 'REG_SZ', '/d', this.#command, '/f']);
    if (r.code !== 0) throw new Error(`No se pudo activar el arranque automático: ${r.stderr.trim()}`);
  }

  async disable(): Promise<void> {
    if (!(await this.enabled())) return;
    const r = await run('reg.exe', ['delete', this.#key, '/v', this.#name, '/f']);
    if (r.code !== 0) throw new Error(`No se pudo quitar el arranque automático: ${r.stderr.trim()}`);
  }
}

// macOS (LaunchAgent) y Linux (XDG autostart): un archivo en la carpeta del usuario.
export class FileAutostart implements Autostart {
  readonly #file: string;
  readonly #content: string;

  constructor(file: string, content: string) {
    this.#file = file;
    this.#content = content;
  }

  async enabled(): Promise<boolean> {
    return readFile(this.#file, 'utf8').then(
      () => true,
      () => false,
    );
  }

  async enable(): Promise<void> {
    await mkdir(path.dirname(this.#file), { recursive: true });
    await writeFile(this.#file, this.#content);
  }

  async disable(): Promise<void> {
    await rm(this.#file, { force: true });
  }
}

const xml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// `argv`: programa y argumentos para arrancar la app sin ventana.
export function systemAutostart(argv: readonly string[], platform: NodeJS.Platform = process.platform, home: string = homedir(), env: NodeJS.ProcessEnv = process.env): Autostart {
  if (platform === 'win32') return new WindowsAutostart(argv.map((a) => (/[\s"]/.test(a) ? `"${a.replace(/"/g, '')}"` : a)).join(' '));
  if (platform === 'darwin') {
    const plist = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
      '<plist version="1.0"><dict>',
      '  <key>Label</key><string>org.minigit.desktop</string>',
      `  <key>ProgramArguments</key><array>${argv.map((a) => `<string>${xml(a)}</string>`).join('')}</array>`,
      '  <key>RunAtLoad</key><true/>',
      '</dict></plist>',
      '',
    ].join('\n');
    return new FileAutostart(path.join(home, 'Library', 'LaunchAgents', 'org.minigit.desktop.plist'), plist);
  }
  // Desktop Entry: los argumentos con espacios van entre comillas dobles.
  const exec = argv.map((a) => (/[\s"\\`$]/.test(a) ? `"${a.replace(/(["\\`$])/g, '\\$1')}"` : a)).join(' ');
  const entry = ['[Desktop Entry]', 'Type=Application', 'Name=Minigit', 'Comment=Replica tus repositorios git en varias plataformas', `Exec=${exec}`, 'X-GNOME-Autostart-enabled=true', 'Terminal=false', ''].join('\n');
  return new FileAutostart(path.join(env['XDG_CONFIG_HOME']?.trim() || path.join(home, '.config'), 'autostart', 'minigit.desktop'), entry);
}

// Linux: dónde deja el programa el paquete .deb (solo esa copia se puede actualizar sola, con apt).
export const DEB_EXE = '/usr/bin/minigit';

// Linux: el programa que hace de ventana (linux/ventana.py): el del paquete .deb o el del proyecto. null si no está.
export function linuxWindow(root: string, exists: (file: string) => boolean = existsSync): string | null {
  return ['/usr/share/minigit/ventana.py', path.join(root, 'linux', 'ventana.py')].find((f) => exists(f)) ?? null;
}

// Instala el .deb descargado; pkexec pide la contraseña en una ventana del escritorio. Termina con todo instalado.
export async function installDeb(file: string): Promise<void> {
  const r = await new Promise<{ code: number; stderr: string }>((resolve) =>
    execFile('pkexec', ['apt-get', 'install', '-y', '-o', 'DPkg::Lock::Timeout=60', file], { timeout: 14 * 60_000 }, (error, _out, stderr) =>
      resolve({ code: error ? (typeof error.code === 'number' ? error.code : 1) : 0, stderr: String(stderr) }),
    ),
  );
  if (r.code === 126 || r.code === 127) throw new Error('Hace falta tu contraseña para instalar la versión nueva.');
  if (r.code !== 0) throw new Error(`No se pudo instalar la versión nueva: ${r.stderr.trim().split('\n').at(-1) ?? ''}`);
}

// Vuelve a abrir la app instalada en cuanto este proceso termine.
export function reopenAfterExit(args: readonly string[], pid: number = process.pid): void {
  spawn('/bin/sh', ['-c', 'while kill -0 "$1" 2>/dev/null; do sleep 0.3; done; shift; exec "$@"', 'sh', String(pid), DEB_EXE, ...args], { detached: true, stdio: 'ignore' }).unref();
}

// Windows: lanzador que arranca la app sin ventana de consola (wscript). Pasa sus argumentos (por ejemplo
// --background) a la app. Las rutas de Windows no pueden llevar comillas dobles.
// `command`: el programa y sus argumentos (Minigit.exe, o node y el script). Siempre con --hidden: la app
// sabe así que no tiene ventana (y que un error se dice en una ventana de aviso).
export function windowsLauncher(command: readonly string[], dataDir: string): string {
  const q = (s: string) => `""${s.replace(/"/g, '')}""`;
  return [
    "' Generado por Minigit: arranca la app de escritorio sin ventana.",
    'Dim args, i',
    'args = ""',
    'For i = 0 To WScript.Arguments.Count - 1',
    '  If WScript.Arguments(i) = "--background" Then args = args & " --background"',
    'Next',
    `CreateObject("WScript.Shell").Run "${[...command, `--data-dir=${dataDir}`].map(q).join(' ')} --hidden" & args, 0, False`,
    '',
  ].join('\r\n');
}

// Dónde se instala el .exe (para el usuario, sin permisos de administrador).
export function installedExePath(env: NodeJS.ProcessEnv = process.env, home: string = homedir()): string {
  return path.join(env['LOCALAPPDATA']?.trim() || path.join(home, 'AppData', 'Local'), 'Programs', 'Minigit', 'Minigit.exe');
}

// El archivo del lanzador: wscript lee como ANSI los .vbs sin BOM, y una ruta con tildes o eñes no
// arrancaría. En UTF-16 con BOM lee cualquier carácter.
export function windowsLauncherFile(content: string): Buffer {
  return Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(content, 'utf16le')]);
}

// Un .ico con una sola imagen PNG (Windows lo admite desde Vista).
export function pngToIco(png: Buffer): Buffer {
  if (png.subarray(1, 4).toString('latin1') !== 'PNG') throw new Error('No es una imagen PNG.');
  const width = png.readUInt32BE(16);
  const height = png.readUInt32BE(20);
  const header = Buffer.alloc(22);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(1, 4);
  header.writeUInt8(width >= 256 ? 0 : width, 6);
  header.writeUInt8(height >= 256 ? 0 : height, 7);
  header.writeUInt8(0, 8);
  header.writeUInt8(0, 9);
  header.writeUInt16LE(1, 10);
  header.writeUInt16LE(32, 12);
  header.writeUInt32LE(png.length, 14);
  header.writeUInt32LE(22, 18);
  return Buffer.concat([header, png]);
}

// Acceso directo de Windows (.lnk). Los datos van por variables de entorno, nunca dentro de la orden.
export async function windowsShortcut(options: { file: string; target: string; args: string; icon: string; workdir: string }): Promise<void> {
  const script =
    "$ErrorActionPreference='Stop'; $s=(New-Object -ComObject WScript.Shell).CreateShortcut($env:MG_LNK); $s.TargetPath=$env:MG_TARGET; $s.Arguments=$env:MG_ARGS; $s.WorkingDirectory=$env:MG_DIR; $s.IconLocation=$env:MG_ICON; $s.Description='Minigit'; $s.Save()";
  await mkdir(path.dirname(options.file), { recursive: true });
  const r = await new Promise<{ code: number; stderr: string }>((resolve) =>
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', script],
      { timeout: 30_000, windowsHide: true, env: { ...process.env, MG_LNK: options.file, MG_TARGET: options.target, MG_ARGS: options.args, MG_DIR: options.workdir, MG_ICON: options.icon } },
      (error, _out, stderr) => resolve({ code: error ? 1 : 0, stderr: String(stderr) }),
    ),
  );
  if (r.code !== 0) throw new Error(`No se pudo crear el acceso directo: ${r.stderr.trim().split('\n')[0] ?? ''}`);
}

export function startMenuShortcut(env: NodeJS.ProcessEnv = process.env, home: string = homedir()): string {
  return path.join(env['APPDATA']?.trim() || path.join(home, 'AppData', 'Roaming'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Minigit.lnk');
}

// La carpeta del escritorio del usuario según Windows (puede estar en OneDrive o en otro sitio).
export function windowsDesktopFolder(): Promise<string> {
  return new Promise((resolve, reject) =>
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', "[Environment]::GetFolderPath('Desktop')"], { windowsHide: true, timeout: 20_000 }, (error, stdout) => {
      const folder = String(stdout).trim();
      if (error || !folder) reject(new Error('No se encontró la carpeta del escritorio.'));
      else resolve(folder);
    }),
  );
}

// Navegadores que pueden abrir una página como ventana de aplicación (sin pestañas ni barra de direcciones),
// del preferido al último. En Windows, Edge viene siempre.
export function appWindowBrowsers(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): string[] {
  if (platform === 'win32') {
    const roots = [env['ProgramFiles(x86)'], env['ProgramFiles'], env['LOCALAPPDATA']].filter((r): r is string => Boolean(r?.trim()));
    return [
      ...roots.map((r) => path.join(r, 'Microsoft', 'Edge', 'Application', 'msedge.exe')),
      ...roots.map((r) => path.join(r, 'Google', 'Chrome', 'Application', 'chrome.exe')),
    ];
  }
  if (platform === 'darwin') {
    return ['/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Chromium.app/Contents/MacOS/Chromium'];
  }
  const dirs = (env['PATH'] ?? '').split(path.delimiter).filter(Boolean);
  return ['microsoft-edge', 'google-chrome', 'google-chrome-stable', 'brave-browser', 'chromium', 'chromium-browser']
    // Los de snap no pueden usar un perfil dentro de una carpeta oculta (~/.local): se abre el navegador normal.
    .flatMap((name) => dirs.filter((d) => !d.startsWith('/snap/')).map((d) => path.join(d, name)));
}

// Los argumentos para abrir `url` como ventana de aplicación, con un perfil propio (no se mezcla con el
// navegador de cada día: ni sus pestañas ni sus sesiones).
export function appWindowArgs(url: string, profileDir: string): string[] {
  return [`--app=${url}`, `--user-data-dir=${profileDir}`, '--no-first-run', '--no-default-browser-check', '--window-size=1280,860'];
}

// Abre la interfaz como una ventana de aplicación. Si no hay ningún navegador que lo permita, en el navegador
// de siempre. Devuelve cuál de las dos.
export async function openAppWindow(url: string, profileDir: string, platform: NodeJS.Platform = process.platform, exists: (file: string) => boolean = existsSync): Promise<'window' | 'browser'> {
  if (!LOCAL_URL.test(url)) throw new Error(`Dirección no permitida: ${url}`);
  const browser = appWindowBrowsers(platform).find((b) => exists(b));
  if (!browser) {
    await openInBrowser(url, platform);
    return 'browser';
  }
  await mkdir(profileDir, { recursive: true });
  await new Promise<void>((resolve, reject) => {
    const child = spawn(browser, appWindowArgs(url, profileDir), { detached: true, stdio: 'ignore', windowsHide: false });
    child.once('error', reject);
    child.once('spawn', () => {
      child.unref();
      resolve();
    });
  });
  return 'window';
}
