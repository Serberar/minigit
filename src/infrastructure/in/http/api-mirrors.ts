import type { ServerResponse } from 'node:http';
import type { Minigit } from '../../../application/ports/in/minigit.ts';
import { type ApiRequest, createInput, field, HttpError, NEXT, readJson, refKind, sendJson, targets } from './http-io.ts';

// Rutas de cada proyecto de Minigit: crearlo, cambiarlo, sus ramas, issues, personas, ajustes y su explorador.
export async function mirrorRoutes(r: ApiRequest): Promise<typeof NEXT | void> {
  const { app, req, res, method, resource, name, action, rest, url } = r;
  if (resource !== 'mirrors' || rest.length > 0) return NEXT;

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
    default:
      throw new HttpError(404, 'Ruta no encontrada.');
  }
  return NEXT;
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
