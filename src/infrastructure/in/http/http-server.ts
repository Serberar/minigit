import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import path from 'node:path';
import type { CreateMirrorInput, Minigit, RefKind, TargetInput } from '../../../application/ports/in/minigit.ts';
import { clientAddress, LoginThrottle, type HttpAuth } from './auth.ts';
import { isGitPath, serveGit, type GitHttpOptions } from './git-http.ts';
import { formatReceiveReport, parsePostReceive, type ReceiveReport } from './post-receive.ts';

export interface HttpServerOptions {
  readonly app: Minigit;
  readonly webDir: string;
  readonly auth: HttpAuth;
  // Nombres de host admitidos en la cabecera Host (en minúsculas, sin puerto).
  readonly allowedHosts: readonly string[];
  readonly throttle?: LoginThrottle;
  // Push y clone por HTTP(S) en /git/<espejo>.git. Sin esto, esas rutas no existen.
  readonly git?: GitHttpOptions;
  // Detrás del proxy de un despliegue: la dirección del cliente se toma de X-Forwarded-For.
  readonly trustProxy?: boolean;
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
  readonly publicUrl: string | null;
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
  // Bytes reservados por los avisos que se están leyendo.
  webhookBytes: number;
  readonly throttle: LoginThrottle;
  readonly allowedHosts: ReadonlySet<string>;
  readonly logError: (error: unknown) => void;
}

const MAX_BODY = 1024 * 1024;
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
const STATUS_BY_KIND: Readonly<Record<string, number>> = { validation: 400, not_found: 404, conflict: 409, unauthorized: 401 };
// Las plataformas mandan avisos de hasta unos pocos megas (las más generosas, 25).
const MAX_WEBHOOK_BODY = 26 * 1024 * 1024;
const MAX_WEBHOOK_BYTES_IN_FLIGHT = 64 * 1024 * 1024;

class HttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

// Adaptador de entrada HTTP: API JSON, sesión de la interfaz, receptor del hook post-receive y archivos de la interfaz.
// Todo exige un Host permitido. La API exige el token de acceso (o una sesión); el receptor, el token del hook.
export function createHttpServer(options: HttpServerOptions): Server {
  const ctx: Context = {
    options,
    webhookBytes: 0,
    throttle: options.throttle ?? new LoginThrottle(),
    allowedHosts: new Set(options.allowedHosts.map((h) => h.toLowerCase())),
    logError: options.logError ?? ((error: unknown) => console.error('[minigit]', error)),
  };
  const server = createServer((req, res) => {
    if (options.logRequest) {
      const started = performance.now();
      // Se toma ahora: cuando la respuesta se cierra, el socket puede no existir ya.
      const client = clientAddress(req, options.trustProxy ?? false);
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
  if (parts[0] === 'webhooks') return webhook(ctx, req, res, method, parts);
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

  if (resource === 'notifications' && name === 'test' && action === undefined) {
    if (method !== 'POST') throw new HttpError(405, 'Método no permitido.');
    return sendJson(res, 200, await app.testNotifications.execute());
  }
  // Cuentas de las plataformas configuradas desde la interfaz (app de escritorio).
  if (resource === 'setup' && name === 'accounts') {
    if (action === undefined && method === 'GET') return sendJson(res, 200, await app.accountSetup.get());
    if (method !== 'POST') throw new HttpError(405, 'Método no permitido.');
    const body = await readJson(req);
    const account = typeof body['account'] === 'string' ? body['account'] : '';
    if (action === undefined) {
      const values = body['values'];
      if (!values || typeof values !== 'object' || Array.isArray(values)) throw new HttpError(400, 'Falta el campo "values".');
      return sendJson(res, 200, await app.accountSetup.save({ family: field(body, 'family'), account, values: values as Record<string, unknown> }));
    }
    if (action === 'remove') return sendJson(res, 200, await app.accountSetup.remove({ family: field(body, 'family'), account }));
    if (action === 'reset') return sendJson(res, 200, await app.accountSetup.reset());
    throw new HttpError(404, 'Ruta no encontrada.');
  }
  if (resource === 'desktop') {
    const desktop = ctx.options.desktop;
    if (!desktop) throw new HttpError(404, 'Solo en la app de escritorio.');
    if (name === undefined && method === 'GET') return sendJson(res, 200, { autostart: await desktop.autostart() });
    // Actualizaciones: GET el estado; POST /check comprueba ahora; POST /install instala la nueva.
    if (name === 'update') {
      if (action === undefined && method === 'GET') return sendJson(res, 200, desktop.update());
      if (method !== 'POST') throw new HttpError(405, 'Método no permitido.');
      if (action === 'check') return sendJson(res, 200, await desktop.checkUpdate());
      if (action === 'install') {
        try {
          return sendJson(res, 202, await desktop.installUpdate());
        } catch (error) {
          throw new HttpError(409, error instanceof Error ? error.message : String(error));
        }
      }
      throw new HttpError(404, 'Ruta no encontrada.');
    }
    if (method !== 'POST') throw new HttpError(405, 'Método no permitido.');
    if (name === 'autostart' && action === undefined) {
      const enabled = (await readJson(req))['enabled'];
      if (typeof enabled !== 'boolean') throw new HttpError(400, 'Falta el campo "enabled" (true o false).');
      await desktop.setAutostart(enabled);
      return sendJson(res, 200, { autostart: await desktop.autostart() });
    }
    if (name === 'open-link' && action === undefined) {
      const link = field(await readJson(req), 'url');
      try {
        await desktop.openLink(link);
      } catch (error) {
        throw new HttpError(400, error instanceof Error ? error.message : String(error));
      }
      return send(res, 204, 'text/plain; charset=utf-8', '');
    }
    if (name === 'open' && action === undefined) {
      await desktop.openWindow();
      return send(res, 204, 'text/plain; charset=utf-8', '');
    }
    if (name === 'quit' && action === undefined) {
      send(res, 202, 'text/plain; charset=utf-8', '');
      // Después de responder: la página puede mostrar que se ha cerrado.
      setTimeout(() => desktop.quit(), 100);
      return;
    }
    throw new HttpError(404, 'Ruta no encontrada.');
  }
  if (resource === 'settings' && name === undefined) {
    if (method !== 'GET') throw new HttpError(405, 'Método no permitido.');
    if (!ctx.options.settings) throw new HttpError(404, 'No disponible.');
    return sendJson(res, 200, await ctx.options.settings());
  }
  // Puesta al día ahora, consultando también las plataformas: devuelve la vuelta terminada.
  if (resource === 'reconcile' && name === undefined) {
    if (method !== 'POST') throw new HttpError(405, 'Método no permitido.');
    await app.reconcile.execute({ pollPlatforms: true });
    return sendJson(res, 200, app.reconcile.lastRun());
  }
  if (resource === 'info' && name === undefined) {
    if (method !== 'GET') throw new HttpError(405, 'Método no permitido.');
    return sendJson(res, 200, ctx.options.info ?? { version: '', local: false, publicUrl: null, storage: '' });
  }
  // Este equipo (solo con Minigit en local): GET el estado y los proyectos encontrados; POST /scan busca.
  if (resource === 'local') {
    if (name === 'projects' && action === undefined && method === 'GET') return sendJson(res, 200, await app.localProjects.get({ waitMs: Number(url.searchParams.get('espera')) || 0 }));
    if (name === 'scan' && action === undefined && method === 'POST') return sendJson(res, 202, await app.localProjects.scan());
    // Carpeta de trabajo: GET la da; POST { path } la cambia (y vuelve a buscar en ella).
    if (name === 'work-folder' && action === undefined) {
      if (method === 'GET') return sendJson(res, 200, await app.localProjects.workFolder());
      if (method !== 'POST') throw new HttpError(405, 'Método no permitido.');
      const body = await readJson(req);
      return sendJson(res, 200, await app.localProjects.setWorkFolder({ path: field(body, 'path') }));
    }
    // Descargar en la carpeta de trabajo: { mirror } o { platform, remote }, y opcionalmente { name }.
    if (name === 'download' && action === undefined && method === 'POST') {
      const body = await readJson(req);
      const text = (k: string) => (typeof body[k] === 'string' ? (body[k] as string) : undefined);
      return sendJson(res, 201, await app.localProjects.download({ mirror: text('mirror'), platform: text('platform'), remote: text('remote'), name: text('name') }));
    }
    if (name === 'clone' && action === undefined && method === 'POST') {
      const body = await readJson(req);
      return sendJson(res, 201, await app.localProjects.clone({ mirror: field(body, 'mirror'), parent: field(body, 'parent'), folder: typeof body['folder'] === 'string' ? body['folder'] : '' }));
    }
    // Acciones sobre un proyecto encontrado: POST /api/local/project/{status|discard|ignore|pull|publish} { path, ... }.
    if (name === 'project' && action !== undefined && method === 'POST') {
      const body = await readJson(req);
      const path = field(body, 'path');
      const p = app.localProjects;
      switch (action) {
        case 'status':
          return sendJson(res, 200, await p.status({ path }));
        case 'discard':
          return sendJson(res, 200, await p.discard({ path, file: typeof body['file'] === 'string' ? body['file'] : undefined }));
        case 'ignore': {
          const files = body['files'];
          if (!Array.isArray(files) || files.some((f) => typeof f !== 'string')) throw new HttpError(400, 'Falta el campo "files" (lista de archivos).');
          return sendJson(res, 200, await p.ignore({ path, files: files as string[] }));
        }
        case 'pull':
          return sendJson(res, 200, await p.pull({ path }));
        case 'publish':
          return sendJson(res, 200, await p.publish({ path, message: typeof body['message'] === 'string' ? body['message'] : '' }));
      }
    }
    // Carpetas (Hazlo por mí): elegir con la ventana del sistema, abrir, ver qué pasaría y conectarla a un proyecto.
    if (action === undefined && method === 'POST' && ['pick-folder', 'open-folder', 'preview-folder', 'link-folder'].includes(name ?? '')) {
      const body = await readJson(req);
      const p = app.localProjects;
      if (name === 'pick-folder') return sendJson(res, 200, await p.pickFolder({ title: typeof body['title'] === 'string' ? body['title'] : '' }));
      if (name === 'open-folder') {
        await p.openFolder({ path: field(body, 'path') });
        return send(res, 204, 'text/plain; charset=utf-8', '');
      }
      if (name === 'preview-folder') return sendJson(res, 200, await p.previewFolder({ path: field(body, 'path') }));
      return sendJson(res, 200, await p.linkFolder({ path: field(body, 'path'), mirror: field(body, 'mirror'), message: typeof body['message'] === 'string' ? body['message'] : undefined }));
    }
    // Identidad de git (nombre y correo de los commits): GET la da; POST { name, email } la cambia.
    if (name === 'identity' && action === undefined) {
      if (method === 'GET') return sendJson(res, 200, await app.localIdentity.get());
      if (method !== 'POST') throw new HttpError(405, 'Método no permitido.');
      const body = await readJson(req);
      const opt = (k: string) => (typeof body[k] === 'string' ? (body[k] as string) : '');
      return sendJson(res, 200, await app.localIdentity.set({ name: opt('name'), email: opt('email') }));
    }
    if (name === 'connect' && action === undefined && method === 'POST') {
      const body = await readJson(req);
      return sendJson(res, 200, await app.localProjects.connect({ path: field(body, 'path'), mirror: field(body, 'mirror'), mode: field(body, 'mode') }));
    }
    throw new HttpError(404, 'Ruta no encontrada.');
  }
  if (resource === 'activity' && name === undefined) {
    if (method !== 'GET') throw new HttpError(405, 'Método no permitido.');
    const q = url.searchParams;
    return sendJson(res, 200, await app.listActivity.execute({ mirror: q.get('mirror') || undefined, kind: q.get('kind') || undefined, before: q.get('before') || undefined, limit: Number(q.get('limit') ?? 50) }));
  }
  if (resource === 'overview' && name === undefined) {
    if (method !== 'GET') throw new HttpError(405, 'Método no permitido.');
    return sendJson(res, 200, await app.getOverview.execute());
  }
  // Cuentas: GET /api/accounts, GET /api/accounts/:plataforma/repositories, POST /api/accounts/:plataforma/adopt.
  if (resource === 'accounts') {
    if (name === undefined) {
      if (method !== 'GET') throw new HttpError(405, 'Método no permitido.');
      return sendJson(res, 200, await app.listAccounts.execute());
    }
    if (action === 'repositories' && rest.length === 0) {
      if (method !== 'GET') throw new HttpError(405, 'Método no permitido.');
      return sendJson(res, 200, await app.listPlatformRepositories.execute({ platform: name }));
    }
    if (action === 'adopt-batch' && rest.length === 0) {
      if (method !== 'POST') throw new HttpError(405, 'Método no permitido.');
      const body = await readJson(req);
      const repos = body['repos'];
      const list = body['targets'];
      if (!Array.isArray(repos)) throw new HttpError(400, 'Falta el campo "repos" (lista de repositorios).');
      if (!Array.isArray(list)) throw new HttpError(400, 'Falta el campo "targets" (lista de plataformas).');
      const obj = (item: unknown, what: string) => {
        if (typeof item !== 'object' || item === null) throw new HttpError(400, `Cada ${what} debe ser un objeto.`);
        return item as Record<string, unknown>;
      };
      return sendJson(
        res,
        202,
        await app.adoptBatch.start({
          platform: name,
          repos: repos.map((item: unknown) => {
            const r = obj(item, 'repositorio');
            if (typeof r['private'] !== 'boolean') throw new HttpError(400, 'Cada repositorio necesita "private" (true o false).');
            return { remote: field(r, 'remote'), fullName: field(r, 'fullName'), name: field(r, 'name'), private: r['private'], description: typeof r['description'] === 'string' ? r['description'] : '', archived: r['archived'] === true };
          }),
          targets: list.map((item: unknown) => {
            const t = obj(item, 'plataforma');
            const owner = t['owner'];
            if (owner !== undefined && typeof owner !== 'string') throw new HttpError(400, 'El campo "owner" debe ser texto.');
            return { platform: field(t, 'platform'), owner };
          }),
        }),
      );
    }
    if (action === 'adopt' && rest.length === 0) {
      if (method !== 'POST') throw new HttpError(405, 'Método no permitido.');
      const body = await readJson(req);
      const list = body['targets'];
      if (!Array.isArray(list)) throw new HttpError(400, 'Falta el campo "targets" (lista de plataformas).');
      if (typeof body['private'] !== 'boolean') throw new HttpError(400, 'Falta el campo "private" (true o false).');
      const description = body['description'];
      if (description !== undefined && typeof description !== 'string') throw new HttpError(400, 'El campo "description" debe ser texto.');
      return sendJson(
        res,
        201,
        await app.adoptRepository.execute({
          platform: name,
          remote: field(body, 'remote'),
          name: field(body, 'name'),
          private: body['private'],
          description,
          targets: list.map((item: unknown) => {
            if (typeof item !== 'object' || item === null) throw new HttpError(400, 'Cada plataforma debe ser un objeto.');
            const t = item as Record<string, unknown>;
            const owner = t['owner'];
            if (owner !== undefined && typeof owner !== 'string') throw new HttpError(400, 'El campo "owner" debe ser texto.');
            return { platform: field(t, 'platform'), owner };
          }),
        }),
      );
    }
    throw new HttpError(404, 'Ruta no encontrada.');
  }
  // Inicio: GET /api/projects (?refresh=1 vuelve a preguntar a los servicios); POST /api/projects/change { mirror | platform + remote, archived?, private? }.
  if (resource === 'projects') {
    if (name === undefined && method === 'GET') return sendJson(res, 200, await app.projects.list({ refresh: url.searchParams.get('refresh') === '1' }));
    if (name === 'hide' && action === undefined && method === 'POST') {
      const body = await readJson(req);
      const remotes = body['remotes'];
      if (!Array.isArray(remotes) || remotes.some((r) => typeof r !== 'string')) throw new HttpError(400, 'Falta el campo "remotes" (lista de repositorios).');
      if (typeof body['hidden'] !== 'boolean') throw new HttpError(400, 'Falta el campo "hidden" (true o false).');
      await app.projects.setHidden({ remotes: remotes as string[], hidden: body['hidden'] });
      return send(res, 204, 'text/plain; charset=utf-8', '');
    }
    if (name === 'change' && action === undefined && method === 'POST') {
      const body = await readJson(req);
      const flag = (k: string) => (typeof body[k] === 'boolean' ? (body[k] as boolean) : undefined);
      if (flag('archived') === undefined && flag('private') === undefined) throw new HttpError(400, 'Falta "archived" o "private" (true o false).');
      const text = (k: string) => (typeof body[k] === 'string' ? (body[k] as string) : undefined);
      return sendJson(res, 200, await app.projects.change({ mirror: text('mirror'), platform: text('platform'), remote: text('remote'), archived: flag('archived'), private: flag('private') }));
    }
    throw new HttpError(404, 'Ruta no encontrada.');
  }
  // Conversión de muchos repositorios en espejos, en segundo plano: GET el estado, POST /cancel la para.
  if (resource === 'adopt-batch') {
    if (name === undefined && method === 'GET') return sendJson(res, 200, await app.adoptBatch.current());
    if (name === 'cancel' && action === undefined && method === 'POST') return sendJson(res, 200, await app.adoptBatch.cancel());
    throw new HttpError(404, 'Ruta no encontrada.');
  }
  if (resource === 'connectors' && name === undefined) {
    if (method !== 'GET') throw new HttpError(405, 'Método no permitido.');
    return sendJson(res, 200, await app.listConnectors.execute());
  }
  if (resource !== 'mirrors' || rest.length > 0) throw new HttpError(404, 'Ruta no encontrada.');

  if (name === undefined) {
    if (method === 'GET') return sendJson(res, 200, await app.listMirrors.execute());
    if (method === 'POST') {
      const body = await readJson(req);
      // Con "create", Minigit crea los repositorios en las plataformas; si no, se dan sus direcciones.
      if (body['create'] !== undefined) return sendJson(res, 201, await app.createMirror.execute(createInput(body)));
      return sendJson(res, 201, await app.registerMirror.execute({ name: field(body, 'name'), targets: targets(body) }));
    }
    throw new HttpError(405, 'Método no permitido.');
  }

  if (action === undefined) {
    if (method === 'GET') return sendJson(res, 200, await app.getMirror.execute({ name }));
    if (method === 'PUT') return sendJson(res, 200, await app.editMirror.execute({ mirror: name, targets: targets(await readJson(req)) }));
    if (method === 'DELETE') {
      const body = await readJson(req);
      return sendJson(res, 200, await app.deleteMirror.execute({ mirror: name, confirm: field(body, 'confirm') }));
    }
    throw new HttpError(405, 'Método no permitido.');
  }
  if (action === 'webhooks' && method === 'GET') return sendJson(res, 200, await app.getWebhooks.execute({ mirror: name }));
  // Issues y pull requests de cada plataforma (?state=open|closed); crear una issue y cerrarla o reabrirla.
  if (action === 'issues' || action === 'pulls') {
    const state = url.searchParams.get('state') ?? 'open';
    if (method === 'GET') {
      return sendJson(res, 200, action === 'issues' ? await app.issues.issues({ mirror: name, state }) : await app.issues.pullRequests({ mirror: name, state }));
    }
    if (method !== 'POST' || action !== 'issues') throw new HttpError(405, 'Método no permitido.');
    const body = await readJson(req);
    const text = body['body'];
    if (text !== undefined && typeof text !== 'string') throw new HttpError(400, 'El campo "body" debe ser texto.');
    return sendJson(res, 201, await app.issues.create({ mirror: name, platform: field(body, 'platform'), title: field(body, 'title'), body: text ?? '' }));
  }
  if (action === 'issue-state') {
    if (method !== 'POST') throw new HttpError(405, 'Método no permitido.');
    const body = await readJson(req);
    if (typeof body['number'] !== 'number') throw new HttpError(400, 'Falta el campo "number".');
    await app.issues.setState({ mirror: name, platform: field(body, 'platform'), number: body['number'], state: field(body, 'state') });
    return sendJson(res, 200, { ok: true });
  }
  // Personas con acceso: GET la lista; POST invita { permission, people: [{ platform, login }] }.
  if (action === 'collaborators') {
    if (method === 'GET') return sendJson(res, 200, await app.collaborators.list({ mirror: name }));
    if (method !== 'POST') throw new HttpError(405, 'Método no permitido.');
    const body = await readJson(req);
    const people = body['people'];
    if (!Array.isArray(people)) throw new HttpError(400, 'Falta el campo "people" (lista de { platform, login }).');
    return sendJson(
      res,
      200,
      await app.collaborators.invite({
        mirror: name,
        permission: field(body, 'permission'),
        people: people.map((item: unknown) => {
          if (typeof item !== 'object' || item === null) throw new HttpError(400, 'Cada persona debe ser un objeto.');
          const p = item as Record<string, unknown>;
          return { platform: field(p, 'platform'), login: field(p, 'login') };
        }),
      }),
    );
  }
  if (action === 'remove-collaborator' || action === 'cancel-invitation') {
    if (method !== 'POST') throw new HttpError(405, 'Método no permitido.');
    const body = await readJson(req);
    if (action === 'remove-collaborator') await app.collaborators.remove({ mirror: name, platform: field(body, 'platform'), login: field(body, 'login') });
    else await app.collaborators.cancelInvitation({ mirror: name, platform: field(body, 'platform'), id: field(body, 'id') });
    return sendJson(res, 200, { ok: true });
  }
  // Ajustes del repositorio en todas sus plataformas.
  if (action === 'settings') {
    if (method === 'GET') return sendJson(res, 200, await app.repositorySettings.get({ mirror: name }));
    if (method !== 'PUT') throw new HttpError(405, 'Método no permitido.');
    const body = await readJson(req);
    const optional = <T>(key: string, type: 'string' | 'boolean'): T | undefined => {
      const value = body[key];
      if (value === undefined) return undefined;
      if (typeof value !== type) throw new HttpError(400, `El campo "${key}" debe ser ${type === 'string' ? 'texto' : 'true o false'}.`);
      return value as T;
    };
    return sendJson(
      res,
      200,
      await app.repositorySettings.update({
        mirror: name,
        name: optional<string>('name', 'string'),
        description: optional<string>('description', 'string'),
        private: optional<boolean>('private', 'boolean'),
        archived: optional<boolean>('archived', 'boolean'),
        defaultBranch: optional<string>('defaultBranch', 'string'),
      }),
    );
  }
  // Explorador del repositorio: solo lectura, con los datos en la consulta (?ref=&path=...).
  if (method === 'GET' && action !== undefined && EXPLORE.has(action)) return explore(app, name, action, url.searchParams, res);

  if (method !== 'POST') throw new HttpError(405, 'Método no permitido.');
  switch (action) {
    case 'push': {
      const body = await readJson(req);
      const result = await app.pushChange.execute({ mirror: name, branch: field(body, 'branch'), commit: field(body, 'commit') });
      return sendJson(res, 200, result);
    }
    case 'retry': {
      const body = await readJson(req);
      return sendJson(res, 200, await app.retryPending.execute({ mirror: name, branch: field(body, 'branch') }));
    }
    // Vista previa: qué se perdería con cada forma de resolver una divergencia. No cambia nada.
    case 'resolution': {
      const body = await readJson(req);
      return sendJson(res, 200, await app.previewResolution.execute({ mirror: name, branch: field(body, 'branch') }));
    }
    case 'resolve': {
      const body = await readJson(req);
      return sendJson(
        res,
        200,
        await app.resolveDivergence.execute({ mirror: name, branch: field(body, 'branch'), keep: field(body, 'keep'), confirm: field(body, 'confirm') }),
      );
    }
    // Borrar una rama o etiqueta en todas partes: vista previa y borrado confirmado.
    case 'delete-preview': {
      const body = await readJson(req);
      return sendJson(res, 200, await app.previewRefDeletion.execute({ mirror: name, kind: refKind(body), name: field(body, 'name') }));
    }
    case 'delete-ref': {
      const body = await readJson(req);
      return sendJson(
        res,
        200,
        await app.deleteRef.execute({ mirror: name, kind: refKind(body), name: field(body, 'name'), confirm: field(body, 'confirm') }),
      );
    }
    case 'migrate': {
      const body = await readJson(req);
      return sendJson(res, 200, await app.migrateMirror.execute({ mirror: name, source: field(body, 'source') }));
    }
    case 'tags':
      return sendJson(res, 200, await app.pushTags.execute({ mirror: name }));
    case 'sync':
      return sendJson(res, 200, await app.syncMirror.execute({ mirror: name }));
    case 'rename':
      return sendJson(res, 200, await app.renameMirror.execute({ mirror: name, name: field(await readJson(req), 'name') }));
    case 'webhooks':
      return sendJson(res, 200, await app.configureWebhooks.execute({ mirror: name }));
    default:
      throw new HttpError(404, 'Ruta no encontrada.');
  }
}

const EXPLORE = new Set(['refs', 'log', 'commit', 'tree', 'file', 'raw']);

async function explore(app: Minigit, mirror: string, action: string, query: URLSearchParams, res: ServerResponse): Promise<void> {
  const ref = query.get('ref') ?? undefined;
  const path = query.get('path') ?? undefined;
  const { explore: x } = app;
  switch (action) {
    case 'refs':
      return sendJson(res, 200, await x.refs({ mirror }));
    case 'log':
      return sendJson(res, 200, await x.log({ mirror, ref, path, skip: Number(query.get('skip') ?? 0) }));
    case 'commit':
      return sendJson(res, 200, await x.commit({ mirror, sha: query.get('sha') ?? '' }));
    case 'tree':
      return sendJson(res, 200, await x.tree({ mirror, ref, path }));
    case 'file':
      return sendJson(res, 200, await x.file({ mirror, ref, path: path ?? '' }));
    default: {
      // Descarga: siempre como archivo adjunto y sin interpretar (un HTML del repositorio no se ejecuta aquí).
      const file = await x.raw({ mirror, ref, path: path ?? '' });
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Length': String(file.size),
        'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(file.name)}`,
        'Content-Security-Policy': "default-src 'none'; sandbox",
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'no-store',
      });
      // Si el cliente se va a mitad, se deja de leer: al salir del bucle se cierra el flujo (y git termina).
      let gone = false;
      res.once('close', () => (gone = true));
      for await (const chunk of file.data) {
        if (gone) break;
        if (!res.write(chunk)) {
          await new Promise((resolve) => {
            res.once('drain', resolve);
            res.once('close', resolve);
          });
        }
      }
      if (!gone) res.end();
      return;
    }
  }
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

  const who = `api:${clientAddress(req, ctx.options.trustProxy ?? false)}`;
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
  const who = `${scope}:${clientAddress(req, ctx.options.trustProxy ?? false)}`;
  if (presented && ctx.throttle.blocked(who)) throw new HttpError(429, 'Demasiados intentos fallidos. Espera unos minutos.');
  if (allowed) return;
  if (presented) ctx.throttle.fail(who);
  throw new HttpError(401, message);
}

// Git por HTTP: sin credenciales válidas responde 401 con WWW-Authenticate, para que git pida usuario y
// contraseña (la contraseña es el token de acceso). Los fallos cuentan para el bloqueo, en su propia cuenta.
function authorizeGit(ctx: Context, req: IncomingMessage, res: ServerResponse): boolean {
  const presented = ctx.options.auth.presentsCredentials(req);
  const who = `git:${clientAddress(req, ctx.options.trustProxy ?? false)}`;
  if (presented && ctx.throttle.blocked(who)) throw new HttpError(429, 'Demasiados intentos fallidos. Espera unos minutos.');
  if (ctx.options.auth.allowsGit(req)) return true;
  if (presented) ctx.throttle.fail(who);
  res.setHeader('WWW-Authenticate', 'Basic realm="Minigit", charset="UTF-8"');
  send(res, 401, 'text/plain; charset=utf-8', 'Usa como contraseña el token de acceso de Minigit.\n');
  return false;
}

// Aviso de una plataforma: /webhooks/<espejo>/<plataforma>. No lleva el token de Minigit: lo autentica la
// firma de la plataforma, que verifica su conector. No hay bloqueo por dirección: las plataformas envían
// desde direcciones compartidas, y bloquearlas por las firmas falsas de otro cortaría los avisos legítimos.
// Adivinar un secreto de 256 bits es imposible, así que no hace falta.
// Como llegan sin autenticar, se limita la memoria que pueden ocupar los avisos que se están leyendo a la vez
// (los normales son de pocos KB: un push de muchas ramas, con un aviso por rama, cabe de sobra).
async function webhook(ctx: Context, req: IncomingMessage, res: ServerResponse, method: string, parts: string[]): Promise<void> {
  const [, mirror, platform, ...rest] = parts;
  if (!mirror || !platform || rest.length > 0) throw new HttpError(404, 'Ruta no encontrada.');
  if (method !== 'POST') throw new HttpError(405, 'Método no permitido.');
  const declared = Number(req.headers['content-length'] ?? 0);
  if (declared > MAX_WEBHOOK_BODY) throw new HttpError(413, 'El aviso es demasiado grande.');
  const reserve = declared > 0 ? declared : MAX_WEBHOOK_BODY;
  if (ctx.webhookBytes + reserve > MAX_WEBHOOK_BYTES_IN_FLIGHT) {
    res.setHeader('Retry-After', '5');
    throw new HttpError(503, 'Demasiados avisos a la vez. Reinténtalo en unos segundos.');
  }
  ctx.webhookBytes += reserve;
  try {
    const body = await readText(req, MAX_WEBHOOK_BODY);
    const headers: Record<string, string> = {};
    for (const [key, value] of Object.entries(req.headers)) {
      if (value !== undefined) headers[key.toLowerCase()] = Array.isArray(value) ? value.join(', ') : value;
    }
    const result = await ctx.options.app.receiveWebhook.execute({ mirror, platform, headers, body });
    return sendJson(res, result.status === 'accepted' ? 202 : 200, result);
  } finally {
    ctx.webhookBytes -= reserve;
  }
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

async function readText(req: IncomingMessage, limit = MAX_BODY): Promise<string> {
  if (Number(req.headers['content-length'] ?? 0) > limit) throw new HttpError(413, 'La petición es demasiado grande.');
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = chunk as Buffer;
    size += buffer.length;
    if (size > limit) throw new HttpError(413, 'La petición es demasiado grande.');
    chunks.push(buffer);
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function readJson(req: IncomingMessage, limit = MAX_BODY): Promise<Record<string, unknown>> {
  if (!String(req.headers['content-type'] ?? '').startsWith('application/json')) {
    throw new HttpError(415, 'Se espera un cuerpo JSON (Content-Type: application/json).');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readText(req, limit));
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(400, 'El cuerpo no es JSON válido.');
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new HttpError(400, 'Se espera un objeto JSON.');
  }
  return parsed as Record<string, unknown>;
}

function field(body: Record<string, unknown>, key: string): string {
  const value = body[key];
  if (typeof value !== 'string') throw new HttpError(400, `Falta el campo "${key}".`);
  return value;
}

function refKind(body: Record<string, unknown>): RefKind {
  const kind = field(body, 'kind');
  if (kind !== 'branch' && kind !== 'tag') throw new HttpError(400, 'El campo "kind" debe ser "branch" o "tag".');
  return kind;
}

function targets(body: Record<string, unknown>): TargetInput[] {
  const list = body['targets'];
  if (!Array.isArray(list)) throw new HttpError(400, 'Falta el campo "targets" (lista de plataformas).');
  return list.map((item: unknown) => {
    if (typeof item !== 'object' || item === null) throw new HttpError(400, 'Cada plataforma debe ser un objeto.');
    const t = item as Record<string, unknown>;
    return { platform: field(t, 'platform'), remote: field(t, 'remote') };
  });
}

function createInput(body: Record<string, unknown>): CreateMirrorInput {
  const create = body['create'];
  if (typeof create !== 'object' || create === null || Array.isArray(create)) throw new HttpError(400, 'El campo "create" debe ser un objeto.');
  const c = create as Record<string, unknown>;
  if (typeof c['private'] !== 'boolean') throw new HttpError(400, 'Falta el campo "create.private" (true o false).');
  const list = c['platforms'];
  if (!Array.isArray(list)) throw new HttpError(400, 'Falta el campo "create.platforms" (lista de plataformas).');
  const description = c['description'];
  if (description !== undefined && typeof description !== 'string') throw new HttpError(400, 'El campo "create.description" debe ser texto.');
  return {
    name: field(body, 'name'),
    private: c['private'],
    ...(description === undefined ? {} : { description }),
    platforms: list.map((item: unknown) => {
      if (typeof item !== 'object' || item === null) throw new HttpError(400, 'Cada plataforma debe ser un objeto.');
      const p = item as Record<string, unknown>;
      const owner = p['owner'];
      if (owner !== undefined && typeof owner !== 'string') throw new HttpError(400, 'El campo "owner" debe ser texto.');
      return { platform: field(p, 'platform'), ...(owner === undefined ? {} : { owner }) };
    }),
  };
}

function decodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    throw new HttpError(400, 'Dirección mal formada.');
  }
}

function errorKind(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('kind' in error)) return undefined;
  const kind = (error as { kind: unknown }).kind;
  return typeof kind === 'string' && kind in STATUS_BY_KIND ? kind : undefined;
}

function sendError(res: ServerResponse, error: unknown, logError: (error: unknown) => void): void {
  const kind = errorKind(error);
  let status = 500;
  let message = 'Error interno del servidor.';
  if (error instanceof HttpError) {
    status = error.status;
    message = error.message;
  } else if (kind !== undefined) {
    status = STATUS_BY_KIND[kind] ?? 500;
    message = (error as Error).message;
  } else {
    logError(error);
  }
  if (res.headersSent) return void res.end();
  sendJson(res, status, { error: message });
}

function sendJson(res: ServerResponse, status: number, data: unknown): void {
  send(res, status, 'application/json; charset=utf-8', JSON.stringify(data));
}

function send(res: ServerResponse, status: number, type: string, body: string | Buffer): void {
  res.statusCode = status;
  res.setHeader('Content-Type', type);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'no-store');
  res.end(body);
}
