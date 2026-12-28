import { execFile, spawn } from 'node:child_process';

export interface GitRun {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

export interface GitRunOptions {
  readonly cwd?: string;
  // Variables que se añaden al entorno del proceso (ya limpio de las heredadas peligrosas).
  readonly env?: NodeJS.ProcessEnv;
  readonly timeoutMs?: number;
}

// Variables heredadas que cambiarían a qué repositorio o con qué configuración trabaja git. Si Minigit se
// lanza desde un hook o un script que las define, git escribiría en otro repositorio o usaría otra configuración.
const INHERITED_GIT_VARS = new Set([
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_COMMON_DIR',
  'GIT_INDEX_FILE',
  'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_QUARANTINE_PATH',
  'GIT_NAMESPACE',
  'GIT_PREFIX',
  'GIT_SHALLOW_FILE',
  'GIT_GRAFT_FILE',
  'GIT_REPLACE_REF_BASE',
  'GIT_NO_REPLACE_OBJECTS',
  'GIT_CONFIG',
  'GIT_CONFIG_PARAMETERS',
]);

function isInheritedGitVar(key: string): boolean {
  const name = key.toUpperCase();
  return INHERITED_GIT_VARS.has(name) || name === 'GIT_CONFIG_COUNT' || /^GIT_CONFIG_(KEY|VALUE)_\d+$/.test(name);
}

// Entorno para git: el del proceso sin las variables heredadas peligrosas, más las que pida quien llama
// (que sí puede fijar, por ejemplo, GIT_CONFIG_COUNT para su propia configuración).
function gitEnv(extra: NodeJS.ProcessEnv | undefined): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) if (!isInheritedGitVar(key)) env[key] = value;
  // Los mensajes de git, siempre en inglés: Minigit distingue por ellos algunos fallos ("rejected"...).
  if (process.platform !== 'win32') env['LC_ALL'] = 'C.UTF-8';
  return { ...env, ...extra };
}

// Ejecuta git sin shell y nunca rechaza: el resultado lleva el código de salida.
export function runGit(args: readonly string[], options: GitRunOptions = {}): Promise<GitRun> {
  return new Promise((resolve) => {
    execFile(
      'git',
      [...args],
      {
        ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
        env: gitEnv(options.env),
        timeout: options.timeoutMs ?? 120_000,
        windowsHide: true,
        maxBuffer: 10 * 1024 * 1024,
      },
      (error, stdout, stderr) => {
        resolve({
          code: error ? (typeof error.code === 'number' ? error.code : 1) : 0,
          stdout: String(stdout),
          stderr: String(stderr) || (error && !stdout ? error.message : ''),
        });
      },
    );
  });
}

export interface GitBytes {
  readonly code: number;
  readonly data: Buffer;
  // La salida pasaba de `limit` y se cortó (git se para en ese momento).
  readonly truncated: boolean;
}

// Como runGit, pero la salida en bytes y con un tope: para leer archivos del repositorio, que pueden ser
// binarios o enormes. Pasado el tope se corta y se para git.
export function runGitBytes(args: readonly string[], options: GitRunOptions & { readonly limit: number }): Promise<GitBytes> {
  return new Promise((resolve) => {
    const child = spawn('git', [...args], {
      ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
      env: gitEnv(options.env),
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const chunks: Buffer[] = [];
    let size = 0;
    let truncated = false;
    const timer = setTimeout(() => child.kill(), options.timeoutMs ?? 120_000);
    child.stdout.on('data', (chunk: Buffer) => {
      if (truncated) return;
      const room = options.limit - size;
      if (chunk.length > room) {
        chunks.push(chunk.subarray(0, room));
        size = options.limit;
        truncated = true;
        child.kill();
        return;
      }
      chunks.push(chunk);
      size += chunk.length;
    });
    child.on('error', () => undefined);
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code: truncated ? 0 : (code ?? 1), data: Buffer.concat(chunks), truncated });
    });
  });
}

// Salida de git como flujo de bytes (para descargar un archivo sin cargarlo entero en memoria).
export function streamGit(args: readonly string[], options: GitRunOptions = {}): AsyncIterable<Uint8Array> {
  const child = spawn('git', [...args], {
    ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
    env: gitEnv(options.env),
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  child.on('error', () => undefined);
  return child.stdout;
}
