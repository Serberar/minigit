import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';

export interface AuthOptions {
  // Token de acceso de la instalación: API (Authorization: Bearer) e inicio de sesión en la interfaz.
  readonly apiToken: string;
  // Token de los hooks: solo sirve para avisar de un push.
  readonly hookToken: string;
  readonly sessionTtlMs?: number;
  readonly now?: () => number;
}

const COOKIE = 'minigit_session';
const DEFAULT_TTL_MS = 12 * 60 * 60 * 1000;
const MAX_SESSIONS = 1000;

// Autenticación del adaptador HTTP. La sesión de la interfaz es una cookie firmada con HMAC
// (identificador + caducidad + firma) que además tiene que estar entre las sesiones abiertas del servidor:
// cerrar sesión la revoca de verdad. Reiniciar el servidor o cambiar el token cierra todas las sesiones.
export class HttpAuth {
  readonly #apiToken: string;
  readonly #hookToken: string;
  readonly #ttlMs: number;
  readonly #now: () => number;
  // Sesiones abiertas: identificador -> caducidad.
  readonly #sessions = new Map<string, number>();
  // Códigos de entrada de un solo uso (app de escritorio): código -> caducidad.
  readonly #codes = new Map<string, number>();

  constructor(options: AuthOptions) {
    this.#apiToken = options.apiToken;
    this.#hookToken = options.hookToken;
    this.#ttlMs = options.sessionTtlMs ?? DEFAULT_TTL_MS;
    this.#now = options.now ?? Date.now;
  }

  isValidToken(candidate: string): boolean {
    return safeEqual(candidate, this.#apiToken);
  }

  // Petición a la API: token de acceso como Bearer, o sesión de la interfaz.
  allowsApi(req: IncomingMessage): boolean {
    const bearer = bearerOf(req);
    if (bearer !== null) return safeEqual(bearer, this.#apiToken);
    return this.hasSession(req);
  }

  // Si la petición trae alguna credencial (Bearer o cookie de sesión). Solo esas cuentan como intentos fallidos.
  presentsCredentials(req: IncomingMessage): boolean {
    return bearerOf(req) !== null || cookieOf(req, COOKIE) !== null;
  }

  // Git por HTTPS: git manda el token como contraseña (Basic; el usuario da igual) o como Bearer.
  allowsGit(req: IncomingMessage): boolean {
    const password = basicPasswordOf(req);
    if (password !== null) return safeEqual(password, this.#apiToken);
    const bearer = bearerOf(req);
    return bearer !== null && bearer !== '' && safeEqual(bearer, this.#apiToken);
  }

  allowsHook(req: IncomingMessage): boolean {
    const bearer = bearerOf(req);
    return bearer !== null && safeEqual(bearer, this.#hookToken);
  }

  hasSession(req: IncomingMessage): boolean {
    return this.#sessionOf(req) !== null;
  }

  sessionCookie(secure: boolean): string {
    const now = this.#now();
    this.#prune(now);
    const id = randomBytes(18).toString('base64url');
    const exp = now + this.#ttlMs;
    this.#sessions.set(id, exp);
    return cookie(`${id}.${exp}.${this.#sign(id, exp)}`, Math.floor(this.#ttlMs / 1000), secure);
  }

  // Un código para entrar sin escribir el token (la app de escritorio abre el navegador con él). Sirve una vez
  // y caduca en pocos minutos.
  loginCode(ttlMs = 2 * 60 * 1000): string {
    const now = this.#now();
    for (const [code, exp] of this.#codes) if (exp <= now) this.#codes.delete(code);
    if (this.#codes.size > 100) this.#codes.clear();
    const code = randomBytes(24).toString('base64url');
    this.#codes.set(code, now + ttlMs);
    return code;
  }

  // Gasta el código: true si valía.
  redeemLoginCode(code: string): boolean {
    const exp = this.#codes.get(code);
    this.#codes.delete(code);
    return exp !== undefined && exp > this.#now();
  }

  // Cierra la sesión de la petición: su cookie deja de valer aunque alguien la haya copiado.
  endSession(req: IncomingMessage): void {
    const id = this.#sessionOf(req);
    if (id) this.#sessions.delete(id);
  }

  clearedCookie(secure: boolean): string {
    return cookie('', 0, secure);
  }

  #sessionOf(req: IncomingMessage): string | null {
    const value = cookieOf(req, COOKIE);
    if (!value) return null;
    const [id, expires, signature] = value.split('.');
    const exp = Number(expires);
    if (!id || !signature || !Number.isInteger(exp) || exp <= this.#now()) return null;
    if (!safeEqual(signature, this.#sign(id, exp))) return null;
    return this.#sessions.get(id) === exp ? id : null;
  }

  // Quita las caducadas y, si aun así hay demasiadas, las más antiguas.
  #prune(now: number): void {
    for (const [id, exp] of this.#sessions) if (exp <= now) this.#sessions.delete(id);
    for (const id of this.#sessions.keys()) {
      if (this.#sessions.size < MAX_SESSIONS) break;
      this.#sessions.delete(id);
    }
  }

  #sign(id: string, exp: number): string {
    return createHmac('sha256', this.#apiToken).update(`minigit-session:${id}:${exp}`).digest('base64url');
  }
}

// Limita los intentos fallidos de autenticación por dirección.
export class LoginThrottle {
  readonly #failures = new Map<string, { count: number; resetAt: number }>();
  readonly #max: number;
  readonly #windowMs: number;
  readonly #now: () => number;

  constructor(options: { max?: number; windowMs?: number; now?: () => number } = {}) {
    this.#max = options.max ?? 10;
    this.#windowMs = options.windowMs ?? 15 * 60 * 1000;
    this.#now = options.now ?? Date.now;
  }

  blocked(key: string): boolean {
    const entry = this.#failures.get(key);
    if (!entry) return false;
    if (entry.resetAt <= this.#now()) {
      this.#failures.delete(key);
      return false;
    }
    return entry.count >= this.#max;
  }

  fail(key: string): void {
    const now = this.#now();
    const entry = this.#failures.get(key);
    if (!entry || entry.resetAt <= now) this.#failures.set(key, { count: 1, resetAt: now + this.#windowMs });
    else entry.count += 1;
    if (this.#failures.size > 10_000) {
      for (const [k, v] of this.#failures) if (v.resetAt <= now) this.#failures.delete(k);
    }
  }

  succeed(key: string): void {
    this.#failures.delete(key);
  }
}

// Dirección del cliente para limitar intentos. Detrás del proxy del despliegue (trustProxy), todas las
// conexiones vienen del proxy: la dirección real es la última de X-Forwarded-For, la que añade el proxy.
// Sin proxy de confianza no se mira esa cabecera, porque el cliente podría inventarla.
export function clientAddress(req: IncomingMessage, trustProxy: boolean): string {
  if (trustProxy) {
    const forwarded = String(req.headers['x-forwarded-for'] ?? '')
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean);
    const last = forwarded.at(-1);
    if (last) return last;
  }
  return req.socket.remoteAddress ?? 'desconocido';
}

// Comparación en tiempo constante (sobre los resúmenes, para no filtrar la longitud).
function safeEqual(a: string, b: string): boolean {
  const ha = createHash('sha256').update(a).digest();
  const hb = createHash('sha256').update(b).digest();
  return timingSafeEqual(ha, hb);
}

function bearerOf(req: IncomingMessage): string | null {
  const header = req.headers.authorization;
  if (!header) return null;
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
  return match?.[1] ?? '';
}

function basicPasswordOf(req: IncomingMessage): string | null {
  const match = /^Basic\s+([A-Za-z0-9+/=]+)$/i.exec((req.headers.authorization ?? '').trim());
  if (!match?.[1]) return null;
  const decoded = Buffer.from(match[1], 'base64').toString('utf8');
  const colon = decoded.indexOf(':');
  return colon === -1 ? null : decoded.slice(colon + 1);
}

function cookieOf(req: IncomingMessage, name: string): string | null {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const [key, ...rest] = part.trim().split('=');
    if (key === name) return rest.join('=');
  }
  return null;
}

function cookie(value: string, maxAgeSeconds: number, secure: boolean): string {
  return `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAgeSeconds}${secure ? '; Secure' : ''}`;
}
