import { execFile } from 'node:child_process';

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
