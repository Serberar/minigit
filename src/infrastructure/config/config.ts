import path from 'node:path';

export interface Config {
  readonly host: string;
  readonly port: number;
  readonly dataDir: string;
  // Dirección del servidor que usan los hooks de los repositorios locales.
  readonly serverUrl: string;
  // Nombres de host a los que se puede dirigir una petición (cabecera Host). Frena el DNS rebinding.
  readonly allowedHosts: readonly string[];
  // Tiempo máximo de cada operación git con una plataforma.
  readonly gitTimeoutMs: number;
  // Tamaño máximo de un push por HTTP.
  readonly maxPushBytes: number;
  // Puesta al día periódica: cada cuánto, y cada cuánto se consultan las plataformas (0: nunca).
  readonly reconcileMs: number;
  readonly pollMs: number;
  // Dónde se guardan los espejos y el estado: SQLite (por defecto) o los archivos JSON de antes.
  readonly storage: 'sqlite' | 'json';
  // Dónde buscar proyectos en este equipo (solo en local); vacío: los discos o la carpeta del usuario.
  readonly localRoots: readonly string[];
  // Registro: formato (json o text) y nivel mínimo.
  readonly logFormat: 'json' | 'text';
  readonly logLevel: 'debug' | 'info' | 'warn' | 'error';
  // Token de acceso de la instalación, si viene de MINIGIT_API_TOKEN. Si no, se genera y se guarda en los datos.
  readonly apiToken: string | undefined;
}


function whole(env: NodeJS.ProcessEnv, key: string, fallback: number, min: number, max: number): number {
  const raw = env[key]?.trim();
  const value = raw ? Number(raw) : fallback;
  if (!Number.isInteger(value) || value < min || value > max) throw new Error(`${key} debe ser un número entero entre ${min} y ${max}: ${raw}`);
  return value;
}

export const MIN_TOKEN_LENGTH = 32;
export const MAX_GIT_TIMEOUT_SECONDS = 24 * 60 * 60;
const LOOPBACK = ['localhost', '127.0.0.1', '[::1]'];

// Configuración del servidor desde variables de entorno. Las credenciales de cada plataforma
// las lee su propio conector.
export function loadConfig(env: NodeJS.ProcessEnv, cwd: string): Config {
  const host = env['MINIGIT_HOST']?.trim() || '127.0.0.1';
  const rawPort = env['MINIGIT_PORT'] ?? env['PORT'] ?? '4000';
  const port = Number(rawPort);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`El puerto no es válido (1-65535): ${rawPort}`);
  }

  // Los temporizadores de Node no admiten más de ~24,8 días: por encima, Node los deja en 1 ms.
  const timeoutSeconds = Number(env['MINIGIT_GIT_TIMEOUT'] ?? 600);
  if (!Number.isFinite(timeoutSeconds) || timeoutSeconds <= 0 || timeoutSeconds > MAX_GIT_TIMEOUT_SECONDS) {
    throw new Error(
      `MINIGIT_GIT_TIMEOUT debe ser un número de segundos entre 1 y ${MAX_GIT_TIMEOUT_SECONDS}: ${env['MINIGIT_GIT_TIMEOUT']}`,
    );
  }

  const apiToken = env['MINIGIT_API_TOKEN']?.trim() || undefined;
  if (apiToken !== undefined && apiToken.length < MIN_TOKEN_LENGTH) {
    throw new Error(`MINIGIT_API_TOKEN debe tener al menos ${MIN_TOKEN_LENGTH} caracteres.`);
  }

  const localHost = host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host;
  const serverUrl =
    env['MINIGIT_URL']?.trim() || `http://${localHost.includes(':') ? `[${localHost}]` : localHost}:${port}`;

  const maxPushMb = Number(env['MINIGIT_MAX_PUSH_MB'] ?? 1024);
  if (!Number.isFinite(maxPushMb) || maxPushMb <= 0) {
    throw new Error(`MINIGIT_MAX_PUSH_MB debe ser un número de megas mayor que 0: ${env['MINIGIT_MAX_PUSH_MB']}`);
  }

  const allowed = new Set(LOOPBACK);
  const add = (value: string | undefined): void => {
    const name = hostnameOf(value);
    if (name) allowed.add(name);
  };
  if (host !== '0.0.0.0' && host !== '::') add(host.includes(':') ? `[${host}]` : host);
  add(serverUrl);
  for (const extra of (env['MINIGIT_ALLOWED_HOSTS'] ?? '').split(',')) add(extra);

  return {
    host,
    port,
    dataDir: path.resolve(cwd, env['MINIGIT_DATA_DIR']?.trim() || 'data'),
    serverUrl,
    allowedHosts: [...allowed],
    gitTimeoutMs: Math.round(timeoutSeconds * 1000),
    reconcileMs: whole(env, 'MINIGIT_RECONCILE_SECONDS', 60, 10, 86_400) * 1000,
    pollMs: whole(env, 'MINIGIT_POLL_MINUTES', 10, 0, 1440) * 60 * 1000,
    maxPushBytes: Math.round(maxPushMb * 1024 * 1024),
    storage: oneOf(env, 'MINIGIT_STORAGE', ['sqlite', 'json'], 'sqlite'),
    localRoots: (env['MINIGIT_LOCAL_ROOTS'] ?? '').split(/[;,]/).map((r) => r.trim()).filter(Boolean).map((r) => path.resolve(cwd, r)),
    logFormat: oneOf(env, 'MINIGIT_LOG_FORMAT', ['json', 'text'], env['NODE_ENV'] === 'production' ? 'json' : 'text'),
    logLevel: oneOf(env, 'MINIGIT_LOG_LEVEL', ['debug', 'info', 'warn', 'error'], 'info'),
    apiToken,
  };
}

function oneOf<T extends string>(env: NodeJS.ProcessEnv, key: string, values: readonly T[], fallback: T): T {
  const raw = env[key]?.trim().toLowerCase();
  if (!raw) return fallback;
  if (!(values as readonly string[]).includes(raw)) throw new Error(`${key} debe ser ${values.join(', ')}: ${env[key]}`);
  return raw as T;
}

export function isLoopback(host: string): boolean {
  return ['127.0.0.1', 'localhost', '::1'].includes(host);
}

// Nombre de host (sin puerto, en minúsculas) de una URL o de un "host[:puerto]".
function hostnameOf(value: string | undefined): string | null {
  const raw = value?.trim();
  if (!raw) return null;
  try {
    return new URL(raw.includes('://') ? raw : `http://${raw}`).hostname.toLowerCase() || null;
  } catch {
    throw new Error(`Host no válido en la configuración: ${raw}`);
  }
}
