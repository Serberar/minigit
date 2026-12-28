import { spawn, type ChildProcess } from 'node:child_process';
import { appendFile, stat } from 'node:fs/promises';

export type TrayCommand = 'open' | 'sync' | 'quit';

export interface Tray {
  // Linux: abre (o trae delante) la ventana propia de la app. No está si falta algo del sistema para tenerla.
  open?(url: string): boolean;
  // Muestra un aviso junto al icono (si lo hay).
  notify(title: string, text: string): Promise<void>;
  close(): void;
}

// Una línea de aviso: sin saltos de línea ni tabuladores (separan los campos) y no muy larga.
export function trayLine(title: string, text: string): string {
  const clean = (s: string, max: number) => s.replace(/[\r\n\t]+/g, ' ').trim().slice(0, max);
  return `${clean(title, 60)}\t${clean(text, 250)}\n`;
}

// Linux: un proceso con la ventana de la app (GTK) y su icono junto al reloj. Se le habla por su entrada; al
// cerrarla (o si Minigit muere) termina solo.
function startLinuxWindow(options: { window: string; profile: string; onCommand: (command: TrayCommand) => void; onError: (error: unknown) => void }): Pick<Tray, 'close'> & { open(url: string): boolean } {
  let closing = false;
  let alive = true;
  let errors = '';
  let buffer = '';
  const child = spawn('/usr/bin/python3', ['-I', options.window, '--id=minigit', '--nombre=Minigit', `--perfil=${options.profile}`], { stdio: ['pipe', 'pipe', 'pipe'] });
  const ended = (error: unknown) => {
    if (alive && !closing) options.onError(error);
    alive = false;
  };
  child.once('error', ended);
  child.once('exit', (code) => ended(new Error(`La ventana de Minigit se cerró (código ${code}): ${errors.trim()}`)));
  child.stdin.on('error', () => undefined);
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
    errors = (errors + chunk).slice(-2000);
  });
  child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
    const lines = (buffer + chunk).split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines) if (line === 'open' || line === 'sync' || line === 'quit') options.onCommand(line);
  });
  return {
    open: (url) => alive && (child.stdin.write(`abrir ${url}\n`), true),
    close: () => {
      closing = true;
      child.stdin.end();
    },
  };
}

// Icono en la bandeja de Windows (un PowerShell aparte con el icono y su menú) o en la barra de Linux, con
// su ventana. Si el icono no puede arrancar, la app sigue funcionando igual.
// script: la ruta de windows-tray.ps1 (la da quien arranca la app: con el .exe está en otra carpeta).
// silent: sin icono a la vista ni avisos en pantalla (para las pruebas).
export function startTray(options: { script: string; messages: string; window?: { file: string; profile: string }; onCommand: (command: TrayCommand) => void; onError: (error: unknown) => void; platform?: NodeJS.Platform; silent?: boolean }): Tray {
  const platform = options.platform ?? process.platform;
  // Linux: los avisos salen como notificaciones del escritorio.
  if (platform === 'linux' && !options.silent) {
    const notify = async (title: string, text: string) => {
      const [t = '', b = ''] = trayLine(title, text).trim().split('\t');
      spawn('notify-send', ['--app-name=Minigit', '--icon=minigit', '--', t, b], { stdio: 'ignore' }).once('error', (error: NodeJS.ErrnoException) => {
        // Sin notify-send no hay avisos en pantalla, pero no es un fallo.
        if (error.code !== 'ENOENT') options.onError(error);
      });
    };
    if (!options.window) return { notify, close: () => undefined };
    // Si la ventana se cae, se arranca otra la próxima vez que se pida.
    const { file, profile } = options.window;
    const start = () => startLinuxWindow({ window: file, profile, onCommand: options.onCommand, onError: options.onError });
    let current = start();
    return {
      notify,
      open: (url) => current.open(url) || (current = start()).open(url),
      close: () => current.close(),
    };
  }
  if (platform !== 'win32') return { notify: async () => undefined, close: () => undefined };
  let child: ChildProcess | null = null;
  try {
    child = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', options.script, '-ParentPid', String(process.pid), '-Messages', options.messages, ...(options.silent ? ['-Silent'] : [])],
      { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true },
    );
  } catch (error) {
    options.onError(error);
    return { notify: async () => undefined, close: () => undefined };
  }
  let buffer = '';
  let errors = '';
  let closing = false;
  child.stdout?.setEncoding('utf8').on('data', (chunk: string) => {
    buffer += chunk;
    let nl: number;
    while ((nl = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (line === 'open' || line === 'sync' || line === 'quit') options.onCommand(line);
    }
  });
  child.stderr?.setEncoding('utf8').on('data', (chunk: string) => {
    errors = (errors + chunk).slice(-2000);
  });
  child.once('error', options.onError);
  child.once('exit', (code) => {
    if (code && !closing) options.onError(new Error(`El icono de la bandeja se cerró (código ${code}): ${errors.trim()}`));
  });
  return {
    // Si el icono no está leyendo los avisos (se cerró), el archivo no crece sin fin.
    notify: async (title, text) => {
      const size = await stat(options.messages).then((s) => s.size, () => 0);
      if (size > 64 * 1024) return;
      await appendFile(options.messages, trayLine(title, text), 'utf8').catch(options.onError);
    },
    close: () => {
      closing = true;
      child?.kill();
      child = null;
    },
  };
}
