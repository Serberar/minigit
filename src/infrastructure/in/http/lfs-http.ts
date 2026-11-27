import { createHash, randomBytes } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync } from 'node:fs';
import { mkdir, rename, rm, stat } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';

// Servidor Git LFS de un espejo: /git/<espejo>.git/info/lfs/... (API "batch" y transferencia "basic").
// Los objetos se guardan donde los guarda git-lfs en un repositorio bare (<repo>/lfs/objects/aa/bb/<oid>),
// así `git lfs push` desde ese repositorio los replica en las plataformas.
// Especificación: docs/api/batch.md del proyecto git-lfs.

export interface LfsOptions {
  // Carpeta del repositorio bare del espejo.
  readonly repository: string;
  // Dirección base del servidor tal como la ven los clientes (las acciones llevan direcciones absolutas).
  readonly baseUrl: string;
  readonly mirror: string;
  // Tamaño máximo de un objeto.
  readonly maxObjectBytes: number;
}

const LFS_JSON = 'application/vnd.git-lfs+json';
const OID = /^[0-9a-f]{64}$/;
const MAX_BATCH_BODY = 1024 * 1024;
const MAX_BATCH_OBJECTS = 1000;
// Lo que tarda en caducar una acción (las direcciones no llevan secreto: valen mientras valga el token).
const EXPIRES_IN = 3600;

interface BatchObject {
  readonly oid: string;
  readonly size: number;
}

export async function serveLfs(options: LfsOptions, rest: string, req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (!existsSync(options.repository)) return lfsError(res, 404, 'No existe ese repositorio.');
  const method = req.method ?? 'GET';
  if (rest === '/info/lfs/objects/batch') {
    if (method !== 'POST') return lfsError(res, 405, 'Método no permitido.');
    return batch(options, req, res);
  }
  const object = /^\/info\/lfs\/objects\/([0-9a-f]{64})$/.exec(rest)?.[1];
  if (object) {
    if (method === 'PUT') return upload(options, object, req, res);
    if (method === 'GET') return download(options, object, res);
    return lfsError(res, 405, 'Método no permitido.');
  }
  // Bloqueos de archivos y demás: no se ofrecen. git-lfs lo entiende y sigue sin ellos.
  return lfsError(res, 404, 'Minigit no ofrece esta parte de la API de Git LFS.');
}

export function isLfsPath(rest: string): boolean {
  return rest.startsWith('/info/lfs/');
}

function objectPath(repository: string, oid: string): string {
  return path.join(repository, 'lfs', 'objects', oid.slice(0, 2), oid.slice(2, 4), oid);
}

async function batch(options: LfsOptions, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const type = String(req.headers['content-type'] ?? '');
  if (!type.startsWith(LFS_JSON) && !type.startsWith('application/json')) return lfsError(res, 415, `Se espera ${LFS_JSON}.`);
  let body: unknown;
  try {
    body = JSON.parse(await readLimited(req, MAX_BATCH_BODY));
  } catch (error) {
    if (error instanceof TooLarge) return lfsError(res, 413, 'Petición demasiado grande.');
    return lfsError(res, 422, 'El cuerpo no es JSON válido.');
  }
  const request = body as { operation?: unknown; transfers?: unknown; objects?: unknown };
  if (request === null || typeof request !== 'object') return lfsError(res, 422, 'Se espera un objeto JSON.');
  const operation = request.operation;
  if (operation !== 'upload' && operation !== 'download') return lfsError(res, 422, 'Operación desconocida.');
  if (Array.isArray(request.transfers) && request.transfers.length > 0 && !request.transfers.includes('basic')) {
    return lfsError(res, 422, 'Solo se admite la transferencia "basic".');
  }
  if (!Array.isArray(request.objects) || request.objects.length > MAX_BATCH_OBJECTS) {
    return lfsError(res, 422, `Se espera una lista de hasta ${MAX_BATCH_OBJECTS} objetos.`);
  }
  const href = (oid: string) => `${options.baseUrl.replace(/\/+$/, '')}/git/${options.mirror}.git/info/lfs/objects/${oid}`;
  // Las acciones vuelven a este servidor con las mismas credenciales.
  const header: Record<string, string> = {};
  if (req.headers.authorization) header['Authorization'] = String(req.headers.authorization);

  const objects = await Promise.all(
    request.objects.map(async (raw: unknown) => {
      const o = raw as Partial<BatchObject>;
      const oid = typeof o?.oid === 'string' ? o.oid : '';
      const size = typeof o?.size === 'number' ? o.size : -1;
      if (!OID.test(oid) || !Number.isSafeInteger(size) || size < 0) {
        return { oid, size, error: { code: 422, message: 'Objeto no válido.' } };
      }
      if (size > options.maxObjectBytes) return { oid, size, error: { code: 422, message: 'El objeto supera el tamaño máximo.' } };
      const found = await stat(objectPath(options.repository, oid)).catch(() => null);
      const present = found !== null && found.size === size;
      if (operation === 'download') {
        if (!present) return { oid, size, error: { code: 404, message: 'Minigit no tiene ese objeto.' } };
        return { oid, size, authenticated: true, actions: { download: { href: href(oid), header, expires_in: EXPIRES_IN } } };
      }
      // Lo que ya está no se vuelve a subir.
      if (present) return { oid, size, authenticated: true };
      return { oid, size, authenticated: true, actions: { upload: { href: href(oid), header, expires_in: EXPIRES_IN } } };
    }),
  );
  sendLfs(res, 200, { transfer: 'basic', objects, hash_algo: 'sha256' });
}

// Se guarda en un temporal mientras se comprueba el hash: un objeto a medias o falso nunca queda a la vista.
async function upload(options: LfsOptions, oid: string, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const declared = Number(req.headers['content-length'] ?? 0);
  if (declared > options.maxObjectBytes) return lfsError(res, 413, 'El objeto supera el tamaño máximo.');
  const final = objectPath(options.repository, oid);
  const tmpDir = path.join(options.repository, 'lfs', 'tmp');
  await mkdir(tmpDir, { recursive: true });
  const tmp = path.join(tmpDir, `${oid}.${randomBytes(6).toString('hex')}`);
  const hash = createHash('sha256');
  let size = 0;
  let tooLarge = false;
  try {
    await pipeline(
      req,
      async function* (source: AsyncIterable<Buffer>) {
        for await (const chunk of source) {
          size += chunk.length;
          if (size > options.maxObjectBytes) {
            tooLarge = true;
            throw new TooLarge();
          }
          hash.update(chunk);
          yield chunk;
        }
      },
      createWriteStream(tmp),
    );
    if (hash.digest('hex') !== oid) {
      await rm(tmp, { force: true });
      return lfsError(res, 422, 'El contenido no corresponde al identificador del objeto.');
    }
    await mkdir(path.dirname(final), { recursive: true });
    try {
      await rename(tmp, final);
    } catch (error) {
      // Otra subida del mismo objeto llegó antes (en Windows, renombrar sobre un archivo abierto falla): el
      // contenido es el mismo, porque el nombre es su hash.
      await rm(tmp, { force: true });
      if (!existsSync(final)) throw error;
    }
    res.writeHead(200, { 'Cache-Control': 'no-store' });
    res.end();
  } catch {
    await rm(tmp, { force: true });
    if (tooLarge) return lfsError(res, 413, 'El objeto supera el tamaño máximo.');
    // El cliente se fue a mitad: no hay a quién responder.
    if (!res.headersSent && !res.destroyed) lfsError(res, 400, 'Subida incompleta.');
  }
}

async function download(options: LfsOptions, oid: string, res: ServerResponse): Promise<void> {
  const file = objectPath(options.repository, oid);
  const found = await stat(file).catch(() => null);
  if (!found) return lfsError(res, 404, 'Minigit no tiene ese objeto.');
  res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': String(found.size), 'Cache-Control': 'no-store' });
  await pipeline(createReadStream(file), res).catch(() => res.destroy());
}

class TooLarge extends Error {}

async function readLimited(req: IncomingMessage, limit: number): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > limit) throw new TooLarge();
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function sendLfs(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': LFS_JSON, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(JSON.stringify(body));
}

function lfsError(res: ServerResponse, status: number, message: string): void {
  sendLfs(res, status, { message });
}
