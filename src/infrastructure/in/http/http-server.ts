import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import path from 'node:path';
import type { Minigit } from '../../../application/ports/in/minigit.ts';
import { clientAddress, LoginThrottle, type HttpAuth } from './auth.ts';
import { isGitPath, serveGit, type GitHttpOptions } from './git-http.ts';
import { formatReceiveReport, parsePostReceive, type ReceiveReport } from './post-receive.ts';
import { accountRoutes } from './api-accounts.ts';
import { desktopRoutes } from './api-desktop.ts';
import { localRoutes } from './api-local.ts';
import { mirrorRoutes } from './api-mirrors.ts';
import { type ApiRequest, decodeSegment, errorKind, field, HttpError, NEXT, readJson, readText, send, sendError, sendJson } from './http-io.ts';

export interface HttpServerOptions {
  readonly app: Minigit;
  readonly webDir: string;
  readonly auth: HttpAuth;
  // Nombres de host admitidos en la cabecera Host (en minúsculas, sin puerto).
  readonly allowedHosts: readonly string[];
  readonly throttle?: LoginThrottle;
  // Push y clone por HTTP(S) en /git/<espejo>.git. Sin esto, esas rutas no existen.
  readonly git?: GitHttpOptions;
  readonly logError?: (error: unknown) => void;
  // Registro de cada petición atendida (sin la consulta de la URL, que podría llevar datos).
  readonly logRequest?: (request: RequestLog) => void;
  // Si el servidor está sano (por ejemplo, si puede escribir en su disco). Sin esto, /healthz siempre responde ok.
  readonly health?: () => Promise<boolean>;
  // Datos de la instalación para la interfaz (GET /api/info).
  readonly info?: ServerInfo;
  // Detalles de la instalación para la página de Ajustes (GET /api/settings).
  readonly settings?: () => Promise<unknown>;
  // Solo en la app de escritorio: arranque automático, salir y abrir la ventana.
  readonly desktop?: DesktopControls;
}

export interface DesktopControls {
  autostart(): Promise<boolean>;
  setAutostart(enabled: boolean): Promise<void>;
  // Abre la interfaz en el navegador, con la sesión ya iniciada.
  openWindow(): Promise<void>;
  // Abre una página https en el navegador de siempre (donde la persona tiene sus sesiones iniciadas).
  openLink(url: string): Promise<void>;
  quit(): void;
  // Actualizaciones: cómo están, comprobar ahora e instalar la nueva (la app se cierra y se abre la nueva).
  update(): UpdateView;
  checkUpdate(): Promise<UpdateView>;
  installUpdate(): Promise<UpdateView>;
}

export interface UpdateView {
  readonly current: string;
  readonly available: string | null;
  readonly page: string | null;
  readonly canInstall: boolean;
  readonly checkedAt: string | null;
  readonly error: string | null;
  readonly installing: boolean;
}

export interface ServerInfo {
  readonly version: string;
  // Minigit escucha solo en este equipo: la interfaz ofrece las funciones que trabajan en el ordenador.
  readonly local: boolean;
  readonly storage: string;
  // La app de escritorio (sus cuentas, arranque y salida se manejan desde la interfaz).
  readonly desktop?: boolean;
}

export interface RequestLog {
  readonly method: string;
  readonly path: string;
  readonly status: number;
  readonly ms: number;
  readonly client: string;
  // El cliente se fue antes de recibir la respuesta completa.
  readonly aborted: boolean;
}

interface Context {
  readonly options: HttpServerOptions;
  readonly throttle: LoginThrottle;
  readonly allowedHosts: ReadonlySet<string>;
  readonly logError: (error: unknown) => void;
}

// Para enviar un token sobra con esto; sin autenticar no se acepta más.
const MAX_LOGIN_BODY = 4 * 1024;
const STATIC_FILES: Readonly<Record<string, string>> = {
  '/': 'index.html',
  '/index.html': 'index.html',
  '/styles.css': 'styles.css',
  '/favicon.svg': 'favicon.svg',
  '/icono.png': 'icono.png',
};
// Módulos de la interfaz: /js/<nombre>.js y /js/<carpeta>/<nombre>.js, sin otra forma de ruta posible.
const MODULE_PATH = /^\/js\/(?:[a-z]+\/)?[a-z0-9-]+\.js$/;
const CONTENT_TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};


// Adaptador de entrada HTTP: API JSON, sesión de la interfaz, receptor del hook post-receive y archivos de la interfaz.
// Todo exige un Host permitido. La API exige el token de acceso (o una sesión); el receptor, el token del hook.
export function createHttpServer(options: HttpServerOptions): Server {
  const ctx: Context = {
    options,
    throttle: options.throttle ?? new LoginThrottle(),
    allowedHosts: new Set(options.allowedHosts.map((h) => h.toLowerCase())),
    logError: options.logError ?? ((error: unknown) => console.error('[minigit]', error)),
  };
  const server = createServer((req, res) => {
    if (options.logRequest) {
      const started = performance.now();
      // Se toma ahora: cuando la respuesta se cierra, el socket puede no existir ya.
      const client = clientAddress(req);
      let logged = false;
      const log = (): void => {
        if (logged) return;
        logged = true;
        const pathname = (req.url ?? '/').split('?')[0] ?? '/';
        options.logRequest!({
          method: req.method ?? 'GET',
          path: pathname.length > 200 ? `${pathname.slice(0, 200)}…` : pathname,
          status: res.statusCode,
          ms: Math.round(performance.now() - started),
          client,
          aborted: !res.writableFinished,
        });
      };
      res.once('finish', log);
      res.once('close', log);
    }
    handle(ctx, req, res).catch((error: unknown) => sendError(res, error, ctx.logError));
  });
  // Un push grande por HTTP puede tardar más que los 5 minutos que Node permite por defecto para recibir una
  // petición. Las cabeceras siguen teniendo su propio límite (headersTimeout), que es lo que frena a quien
  // abre conexiones y no termina de enviar.
  server.requestTimeout = 60 * 60 * 1000;
  return server;
}

async function handle(ctx: Context, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const { app, auth } = ctx.options;
  const url = new URL(req.url ?? '/', 'http://localhost');
  const method = req.method ?? 'GET';

  // Comprobación de salud para la plataforma de despliegue: no da información y no exige nada.
  if (url.pathname === '/healthz') {
    const healthy = ctx.options.health ? await ctx.options.health() : true;
    return send(res, healthy ? 200 : 503, 'text/plain; charset=utf-8', healthy ? 'ok' : 'sin disco');
  }

  checkHost(ctx, req);
  checkOrigin(req);

  if (isGitPath(url.pathname)) {
    if (!ctx.options.git) throw new HttpError(404, 'No encontrado.');
    if (!authorizeGit(ctx, req, res)) return;
    return serveGit(ctx.options.git, req, res, url);
  }

  const parts = url.pathname.split('/').filter(Boolean).map(decodeSegment);
  // Entrada con un código de un solo uso (la app de escritorio abre así el navegador). Valga o no, se vuelve a
  // la interfaz: sin código válido, pide el token como siempre.
  if (parts[0] === 'entrar' && parts.length === 1 && ctx.options.desktop) {
    if (method !== 'GET') throw new HttpError(405, 'Método no permitido.');
    const code = url.searchParams.get('codigo') ?? '';
    if (code && auth.redeemLoginCode(code)) res.setHeader('Set-Cookie', auth.sessionCookie(isHttps(req)));
    res.writeHead(302, { Location: '/', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
    res.end();
    return;
  }
  if (parts[0] !== 'api') return serveStatic(ctx.options.webDir, url.pathname, method, res);

  const [, resource, name, action, ...rest] = parts;

  if (resource === 'session' && name === undefined) return session(ctx, req, res, method);

  // El hook solo puede avisar de un push, y solo con su propio token.
  if (resource === 'mirrors' && name !== undefined && action === 'receive' && rest.length === 0) {
    if (method !== 'POST') throw new HttpError(405, 'Método no permitido.');
    authorize(ctx, req, auth.allowsHook(req), 'hook', 'Falta el token del hook o no es válido.');
    return receive(ctx, name, await readText(req), res);
  }

  authorize(ctx, req, auth.allowsApi(req), 'api', 'Inicia sesión con el token de acceso.');

  const r: ApiRequest = { app, options: ctx.options, req, res, method, resource, name, action, rest, url };
  for (const routes of [desktopRoutes, localRoutes, accountRoutes, mirrorRoutes]) if ((await routes(r)) !== NEXT) return;
  throw new HttpError(404, 'Ruta no encontrada.');
}


// GET: ¿hay sesión? POST { token }: inicia sesión. DELETE: la cierra.
async function session(ctx: Context, req: IncomingMessage, res: ServerResponse, method: string): Promise<void> {
  const { auth } = ctx.options;
  const secure = isHttps(req);
  if (method === 'GET') return sendJson(res, 200, { authenticated: auth.allowsApi(req) });
  if (method === 'DELETE') {
    auth.endSession(req);
    res.setHeader('Set-Cookie', auth.clearedCookie(secure));
    return send(res, 204, 'text/plain; charset=utf-8', '');
  }
  if (method !== 'POST') throw new HttpError(405, 'Método no permitido.');

  const who = `api:${clientAddress(req)}`;
  if (ctx.throttle.blocked(who)) throw new HttpError(429, 'Demasiados intentos fallidos. Espera unos minutos.');
  const token = field(await readJson(req, MAX_LOGIN_BODY), 'token');
  if (!auth.isValidToken(token)) {
    ctx.throttle.fail(who);
    throw new HttpError(401, 'El token no es correcto.');
  }
  ctx.throttle.succeed(who);
  res.setHeader('Set-Cookie', auth.sessionCookie(secure));
  return send(res, 204, 'text/plain; charset=utf-8', '');
}

// Toda credencial incorrecta cuenta como intento fallido de su dirección; con demasiados, se bloquea un rato.
// Así no se puede probar tokens a fuerza bruta por la API, igual que por el inicio de sesión.
// La API (y el inicio de sesión) y el hook llevan cuentas separadas: en local comparten dirección, y
// equivocarse con el token en la web no debe dejar de replicar los push.
function authorize(ctx: Context, req: IncomingMessage, allowed: boolean, scope: 'api' | 'hook', message: string): void {
  const presented = ctx.options.auth.presentsCredentials(req);
  const who = `${scope}:${clientAddress(req)}`;
  if (presented && ctx.throttle.blocked(who)) throw new HttpError(429, 'Demasiados intentos fallidos. Espera unos minutos.');
  if (allowed) return;
  if (presented) ctx.throttle.fail(who);
  throw new HttpError(401, message);
}

// Git por HTTP: sin credenciales válidas responde 401 con WWW-Authenticate, para que git pida usuario y
// contraseña (la contraseña es el token de acceso). Los fallos cuentan para el bloqueo, en su propia cuenta.
function authorizeGit(ctx: Context, req: IncomingMessage, res: ServerResponse): boolean {
  const presented = ctx.options.auth.presentsCredentials(req);
  const who = `git:${clientAddress(req)}`;
  if (presented && ctx.throttle.blocked(who)) throw new HttpError(429, 'Demasiados intentos fallidos. Espera unos minutos.');
  if (ctx.options.auth.allowsGit(req)) return true;
  if (presented) ctx.throttle.fail(who);
  res.setHeader('WWW-Authenticate', 'Basic realm="Minigit", charset="UTF-8"');
  send(res, 401, 'text/plain; charset=utf-8', 'Usa como contraseña el token de acceso de Minigit.\n');
  return false;
}

// Llamado por el hook post-receive. Responde siempre en texto, que el usuario ve en su `git push`.
// Un fallo en una rama no impide procesar las demás.
async function receive(ctx: Context, mirror: string, body: string, res: ServerResponse): Promise<void> {
  const { app } = ctx.options;
  const { branches, tags } = parsePostReceive(body);
  const reports: ReceiveReport[] = [];
  const failure = (branch: string, error: unknown): ReceiveReport => {
    if (errorKind(error) !== undefined) return { branch, error: (error as Error).message };
    ctx.logError(error);
    return { branch, error: 'error interno del servidor; revisa su registro y reinténtalo desde Minigit.' };
  };
  for (const update of branches) {
    try {
      reports.push({ ok: await app.pushChange.execute({ mirror, ...update }) });
    } catch (error) {
      reports.push(failure(update.branch, error));
    }
  }
  if (tags) {
    try {
      reports.push({ tags: await app.pushTags.execute({ mirror }) });
    } catch (error) {
      reports.push(failure('etiquetas', error));
    }
  }
  send(res, 200, 'text/plain; charset=utf-8', formatReceiveReport(reports));
}

async function serveStatic(webDir: string, pathname: string, method: string, res: ServerResponse): Promise<void> {
  const file = STATIC_FILES[pathname] ?? (MODULE_PATH.test(pathname) ? pathname.slice(1) : undefined);
  if (!file) throw new HttpError(404, 'No encontrado.');
  if (method !== 'GET' && method !== 'HEAD') throw new HttpError(405, 'Método no permitido.');
  const content = await readFile(path.join(webDir, file)).catch(() => {
    throw new HttpError(404, 'No encontrado.');
  });
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; form-action 'self'",
  );
  res.setHeader('Referrer-Policy', 'no-referrer');
  send(res, 200, CONTENT_TYPES[path.extname(file)] ?? 'application/octet-stream', method === 'HEAD' ? '' : content);
}

// Solo se atienden peticiones dirigidas a un host permitido. Una web que redirige su dominio a este
// servidor (DNS rebinding) llega con su propio nombre en Host y se rechaza.
function checkHost(ctx: Context, req: IncomingMessage): void {
  const host = req.headers.host;
  if (!host) throw new HttpError(400, 'Falta la cabecera Host.');
  let hostname: string;
  try {
    hostname = new URL(`http://${host}`).hostname.toLowerCase();
  } catch {
    throw new HttpError(400, 'Cabecera Host no válida.');
  }
  if (!ctx.allowedHosts.has(hostname)) throw new HttpError(403, 'Host no permitido.');
}

// Una web ajena no puede usar la API desde el navegador del usuario.
function checkOrigin(req: IncomingMessage): void {
  const origin = req.headers.origin;
  if (origin === undefined) return;
  let host: string;
  try {
    host = new URL(origin).host;
  } catch {
    throw new HttpError(403, 'Origen no permitido.');
  }
  if (origin === 'null' || host !== req.headers.host) throw new HttpError(403, 'Origen no permitido.');
}

// Detrás del proxy de la plataforma de despliegue, el protocolo original llega en X-Forwarded-Proto.
function isHttps(req: IncomingMessage): boolean {
  const forwarded = String(req.headers['x-forwarded-proto'] ?? '').split(',')[0]?.trim();
  return forwarded === 'https' || Boolean((req.socket as { encrypted?: boolean }).encrypted);
}











