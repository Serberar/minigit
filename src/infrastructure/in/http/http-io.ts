import type { IncomingMessage, ServerResponse } from 'node:http';
import type { CreateMirrorInput, Minigit, RefKind, TargetInput } from '../../../application/ports/in/minigit.ts';
import type { HttpServerOptions } from './http-server.ts';

// Lo común a todas las rutas de la API: leer la petición, responder y los errores con su código HTTP.

// Lo que recibe cada grupo de rutas. Devuelve NEXT si la ruta no es suya (la prueba el siguiente grupo).
export interface ApiRequest {
  readonly app: Minigit;
  readonly options: HttpServerOptions;
  readonly req: IncomingMessage;
  readonly res: ServerResponse;
  readonly method: string;
  readonly resource: string | undefined;
  readonly name: string | undefined;
  readonly action: string | undefined;
  readonly rest: readonly string[];
  readonly url: URL;
}

export const NEXT = Symbol('ruta de otro grupo');

export const MAX_BODY = 1024 * 1024;

export const STATUS_BY_KIND: Readonly<Record<string, number>> = { validation: 400, not_found: 404, conflict: 409, unauthorized: 401 };

export class HttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export async function readText(req: IncomingMessage, limit = MAX_BODY): Promise<string> {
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

export async function readJson(req: IncomingMessage, limit = MAX_BODY): Promise<Record<string, unknown>> {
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

export function field(body: Record<string, unknown>, key: string): string {
  const value = body[key];
  if (typeof value !== 'string') throw new HttpError(400, `Falta el campo "${key}".`);
  return value;
}

export function refKind(body: Record<string, unknown>): RefKind {
  const kind = field(body, 'kind');
  if (kind !== 'branch' && kind !== 'tag') throw new HttpError(400, 'El campo "kind" debe ser "branch" o "tag".');
  return kind;
}

export function targets(body: Record<string, unknown>): TargetInput[] {
  const list = body['targets'];
  if (!Array.isArray(list)) throw new HttpError(400, 'Falta el campo "targets" (lista de plataformas).');
  return list.map((item: unknown) => {
    if (typeof item !== 'object' || item === null) throw new HttpError(400, 'Cada plataforma debe ser un objeto.');
    const t = item as Record<string, unknown>;
    return { platform: field(t, 'platform'), remote: field(t, 'remote') };
  });
}

export function createInput(body: Record<string, unknown>): CreateMirrorInput {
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

export function decodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    throw new HttpError(400, 'Dirección mal formada.');
  }
}

export function errorKind(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('kind' in error)) return undefined;
  const kind = (error as { kind: unknown }).kind;
  return typeof kind === 'string' && kind in STATUS_BY_KIND ? kind : undefined;
}

export function sendError(res: ServerResponse, error: unknown, logError: (error: unknown) => void): void {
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

export function sendJson(res: ServerResponse, status: number, data: unknown): void {
  send(res, status, 'application/json; charset=utf-8', JSON.stringify(data));
}

export function send(res: ServerResponse, status: number, type: string, body: string | Buffer): void {
  res.statusCode = status;
  res.setHeader('Content-Type', type);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'no-store');
  res.end(body);
}
