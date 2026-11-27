import { spawn } from 'node:child_process';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import { isLfsPath, serveLfs } from './lfs-http.ts';

export interface GitHttpOptions {
  // Carpeta con los repositorios bare de los espejos (<nombre>.git).
  readonly projectRoot: string;
  // Tamaño máximo de un push por HTTP (y de cada objeto de Git LFS).
  readonly maxPushBytes: number;
  // Dirección del servidor tal como la ven los clientes: la usa Git LFS en sus respuestas.
  readonly baseUrl: string;
}

// Ruta git de un espejo: /git/<nombre>.git/<resto>. El nombre sigue las reglas de los espejos (minúsculas,
// sin barras ni puntos al principio), así que no puede salirse de la carpeta de repositorios.
const GIT_PATH = /^\/git\/([a-z0-9][a-z0-9._-]{0,63})\.git(\/[A-Za-z0-9._/-]*)?$/;
// Lo único que pide un cliente git por HTTP (protocolo "smart").
const ALLOWED = /^\/(info\/refs|git-upload-pack|git-receive-pack|HEAD)$/;

// Variables heredadas que cambiarían a qué repositorio o con qué configuración trabaja git.
const INHERITED_GIT_VARS = /^(GIT_DIR|GIT_WORK_TREE|GIT_COMMON_DIR|GIT_INDEX_FILE|GIT_OBJECT_DIRECTORY|GIT_ALTERNATE_OBJECT_DIRECTORIES|GIT_QUARANTINE_PATH|GIT_NAMESPACE|GIT_PREFIX|GIT_CONFIG|GIT_CONFIG_PARAMETERS|GIT_CONFIG_COUNT|GIT_CONFIG_(KEY|VALUE)_\d+)$/i;

export function isGitPath(pathname: string): boolean {
  return pathname === '/git' || pathname.startsWith('/git/');
}

// Sirve un repositorio de Minigit con el protocolo HTTP de git, mediante `git http-backend` (CGI).
// El push por HTTP pasa por los mismos hooks que el push local: el repositorio ocupado lo rechaza y
// el post-receive avisa a Minigit para replicar.
export async function serveGit(options: GitHttpOptions, req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
  const match = GIT_PATH.exec(url.pathname);
  const rest = match?.[2] ?? '';
  if (match && isLfsPath(rest)) {
    const repository = path.join(options.projectRoot, `${match[1]}.git`);
    return serveLfs({ repository, baseUrl: options.baseUrl, mirror: match[1]!, maxObjectBytes: options.maxPushBytes }, rest, req, res);
  }
  if (!match || !ALLOWED.test(rest)) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    return void res.end('No existe ese repositorio.\n');
  }
  const method = req.method ?? 'GET';
  if (method !== 'GET' && method !== 'POST') {
    res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
    return void res.end('Método no permitido.\n');
  }
  const declared = Number(req.headers['content-length'] ?? 0);
  if (declared > options.maxPushBytes) {
    res.writeHead(413, { 'Content-Type': 'text/plain; charset=utf-8' });
    return void res.end('El envío supera el tamaño máximo permitido.\n');
  }

  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) if (!INHERITED_GIT_VARS.test(key)) env[key] = value;
  Object.assign(env, {
    GIT_PROJECT_ROOT: options.projectRoot,
    GIT_HTTP_EXPORT_ALL: '1',
    PATH_INFO: `/${match[1]}.git${rest}`,
    REQUEST_METHOD: method,
    QUERY_STRING: url.search.slice(1),
    CONTENT_TYPE: String(req.headers['content-type'] ?? ''),
    REMOTE_USER: 'minigit',
    REMOTE_ADDR: req.socket.remoteAddress ?? '',
    GIT_TERMINAL_PROMPT: '0',
    ...(req.headers['content-encoding'] ? { HTTP_CONTENT_ENCODING: String(req.headers['content-encoding']) } : {}),
    ...(req.headers['git-protocol'] ? { GIT_PROTOCOL: String(req.headers['git-protocol']) } : {}),
  });

  const child = spawn('git', ['http-backend'], { env, windowsHide: true });
  let received = 0;
  let aborted = false;
  const abort = (status: number, message: string): void => {
    if (aborted) return;
    aborted = true;
    child.kill();
    if (!res.headersSent) {
      res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(message);
    } else {
      res.destroy();
    }
  };

  req.on('data', (chunk: Buffer) => {
    received += chunk.length;
    if (received > options.maxPushBytes) abort(413, 'El envío supera el tamaño máximo permitido.\n');
  });
  req.pipe(child.stdin);
  child.stdin.on('error', () => undefined);
  // Si el cliente se va, no se deja a git trabajando.
  res.on('close', () => {
    if (!res.writableFinished) child.kill();
  });

  await new Promise<void>((resolve) => {
    let header = Buffer.alloc(0);
    let headersDone = false;
    child.stdout.on('data', (chunk: Buffer) => {
      if (aborted) return;
      if (headersDone) {
        res.write(chunk);
        return;
      }
      header = Buffer.concat([header, chunk]);
      const end = findHeaderEnd(header);
      if (end === null) {
        if (header.length > 64 * 1024) abort(502, 'Respuesta de git no válida.\n');
        return;
      }
      headersDone = true;
      const { status, headers } = parseCgiHeaders(header.subarray(0, end.index).toString('latin1'));
      res.writeHead(status, { ...headers, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
      const body = header.subarray(end.index + end.length);
      if (body.length > 0) res.write(body);
    });
    child.on('error', () => abort(500, 'No se pudo ejecutar git.\n'));
    child.on('close', () => {
      if (!aborted) {
        if (!headersDone) {
          res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('git no respondió.\n');
        } else {
          res.end();
        }
      }
      resolve();
    });
  });
}

function findHeaderEnd(buffer: Buffer): { index: number; length: number } | null {
  const crlf = buffer.indexOf('\r\n\r\n');
  const lf = buffer.indexOf('\n\n');
  if (crlf === -1 && lf === -1) return null;
  if (crlf !== -1 && (lf === -1 || crlf < lf)) return { index: crlf, length: 4 };
  return { index: lf, length: 2 };
}

function parseCgiHeaders(text: string): { status: number; headers: Record<string, string> } {
  let status = 200;
  const headers: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const colon = line.indexOf(':');
    if (colon <= 0) continue;
    const key = line.slice(0, colon).trim();
    const value = line.slice(colon + 1).trim();
    if (key.toLowerCase() === 'status') status = Number.parseInt(value, 10) || 500;
    else headers[key] = value;
  }
  return { status, headers };
}
