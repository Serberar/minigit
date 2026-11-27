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
  // Detrás del proxy de un despliegue (como Render): la dirección real del cliente llega en X-Forwarded-For.
  readonly trustProxy: boolean;
  // Dirección pública del servidor (por ejemplo, la de Render). Si existe, es la que se da para hacer push
  // por HTTPS (<publicUrl>/git/<espejo>.git).
  readonly publicUrl: string | null;
  // Tamaño máximo de un push por HTTP.
  readonly maxPushBytes: number;
  // Token de acceso de la instalación, si viene de MINIGIT_API_TOKEN. Si no, se genera y se guarda en los datos.
  readonly apiToken: string | undefined;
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

  const rawPublic = env['MINIGIT_PUBLIC_URL']?.trim() || env['RENDER_EXTERNAL_URL']?.trim() || '';
  let publicUrl: string | null = null;
  if (rawPublic) {
    let parsed: URL;
    try {
      parsed = new URL(rawPublic);
    } catch {
      throw new Error(`MINIGIT_PUBLIC_URL no es una URL válida: ${rawPublic}`);
    }
    if (!/^https?:$/.test(parsed.protocol)) throw new Error(`MINIGIT_PUBLIC_URL debe empezar por http:// o https://: ${rawPublic}`);
    publicUrl = parsed.origin + parsed.pathname.replace(/\/+$/, '');
  }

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
  if (publicUrl) add(publicUrl);
  // Render publica el nombre del servicio en esta variable.
  add(env['RENDER_EXTERNAL_HOSTNAME']);
  for (const extra of (env['MINIGIT_ALLOWED_HOSTS'] ?? '').split(',')) add(extra);

  return {
    host,
    port,
    dataDir: path.resolve(cwd, env['MINIGIT_DATA_DIR']?.trim() || 'data'),
    serverUrl,
    allowedHosts: [...allowed],
    gitTimeoutMs: Math.round(timeoutSeconds * 1000),
    publicUrl,
    maxPushBytes: Math.round(maxPushMb * 1024 * 1024),
    trustProxy: ['1', 'true', 'yes', 'si', 'sí'].includes((env['MINIGIT_TRUST_PROXY'] ?? '').trim().toLowerCase()),
    apiToken,
  };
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
