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
  // Puesta al día periódica: cada cuánto, y cada cuánto se consultan las plataformas (0: nunca).
  readonly reconcileMs: number;
  readonly pollMs: number;
  // Avisos por correo; null si no están configurados.
  readonly email: EmailConfig | null;
  // Dónde se guardan los espejos y el estado: SQLite (por defecto) o los archivos JSON de antes.
  readonly storage: 'sqlite' | 'json';
  // Dónde buscar proyectos en este equipo (solo en local); vacío: los discos o la carpeta del usuario.
  readonly localRoots: readonly string[];
  // Registro: formato (json para la plataforma de despliegue, text para una terminal) y nivel mínimo.
  readonly logFormat: 'json' | 'text';
  readonly logLevel: 'debug' | 'info' | 'warn' | 'error';
  // Token de acceso de la instalación, si viene de MINIGIT_API_TOKEN. Si no, se genera y se guarda en los datos.
  readonly apiToken: string | undefined;
}

export interface EmailConfig {
  readonly host: string;
  readonly port: number;
  readonly secure: 'tls' | 'starttls' | 'none';
  readonly user: string | undefined;
  readonly password: string | undefined;
  readonly from: string;
  readonly to: readonly string[];
  // Certificado de una autoridad propia (servidor SMTP con certificado privado).
  readonly caFile: string | undefined;
}

const EMAIL = /^[^\s@<>()",;:\[\]]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;

// SMTP_HOST activa los avisos por correo; entonces SMTP_FROM y MINIGIT_NOTIFY_EMAIL son obligatorios.
function loadEmail(env: NodeJS.ProcessEnv): EmailConfig | null {
  const host = env['SMTP_HOST']?.trim();
  if (!host) return null;
  const port = Number(env['SMTP_PORT'] ?? 587);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`SMTP_PORT no es un puerto válido: ${env['SMTP_PORT']}`);
  const secure = (env['SMTP_SECURE']?.trim().toLowerCase() || (port === 465 ? 'tls' : 'starttls')) as EmailConfig['secure'];
  if (!['tls', 'starttls', 'none'].includes(secure)) throw new Error(`SMTP_SECURE debe ser tls, starttls o none: ${env['SMTP_SECURE']}`);
  const from = env['SMTP_FROM']?.trim() ?? '';
  if (!EMAIL.test(from)) throw new Error(`SMTP_FROM no es una dirección de correo válida: ${from || '(vacío)'}`);
  const to = (env['MINIGIT_NOTIFY_EMAIL'] ?? '').split(',').map((a) => a.trim()).filter(Boolean);
  if (to.length === 0 || !to.every((a) => EMAIL.test(a))) {
    throw new Error(`MINIGIT_NOTIFY_EMAIL debe tener una o más direcciones separadas por comas: ${env['MINIGIT_NOTIFY_EMAIL'] ?? '(vacío)'}`);
  }
  return {
    host,
    port,
    secure,
    user: env['SMTP_USER']?.trim() || undefined,
    password: env['SMTP_PASSWORD'] || undefined,
    from,
    to,
    caFile: env['SMTP_CA_FILE']?.trim() || undefined,
  };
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
    reconcileMs: whole(env, 'MINIGIT_RECONCILE_SECONDS', 60, 10, 86_400) * 1000,
    pollMs: whole(env, 'MINIGIT_POLL_MINUTES', 10, 0, 1440) * 60 * 1000,
    email: loadEmail(env),
    maxPushBytes: Math.round(maxPushMb * 1024 * 1024),
    trustProxy: ['1', 'true', 'yes', 'si', 'sí'].includes((env['MINIGIT_TRUST_PROXY'] ?? '').trim().toLowerCase()),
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
