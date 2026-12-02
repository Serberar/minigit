import { type ApiRequest, field, HttpError, NEXT, readJson, send, sendJson } from './http-io.ts';

// Rutas de la actividad, las cuentas, Inicio (tus proyectos), la conversión de muchos y los conectores.
export async function accountRoutes(r: ApiRequest): Promise<typeof NEXT | void> {
  const { app, req, res, method, resource, name, action, rest, url } = r;
  if (resource === 'activity' && name === undefined) {
    if (method !== 'GET') throw new HttpError(405, 'Método no permitido.');
    const q = url.searchParams;
    return sendJson(res, 200, await app.listActivity.execute({ mirror: q.get('mirror') || undefined, kind: q.get('kind') || undefined, before: q.get('before') || undefined, limit: Number(q.get('limit') ?? 50) }));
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
    // POST /api/projects/delete { key, items: [{ mirror } | { platform, remote }] }: borra en los servicios.
    if (name === 'delete' && action === undefined && method === 'POST') {
      const body = await readJson(req);
      const items = body['items'];
      if (!Array.isArray(items) || items.some((i) => !i || typeof i !== 'object')) throw new HttpError(400, 'Falta el campo "items" (lista de lo que borrar).');
      const str = (o: Record<string, unknown>, k: string) => (typeof o[k] === 'string' ? (o[k] as string) : undefined);
      const list = (items as Record<string, unknown>[]).map((i) => ({ mirror: str(i, 'mirror'), platform: str(i, 'platform'), remote: str(i, 'remote') }));
      return sendJson(res, 200, await app.deleteEverywhere.execute({ key: field(body, 'key'), items: list }));
    }
    throw new HttpError(404, 'Ruta no encontrada.');
  }
  // La clave para borrar: GET si está puesta; POST { key, current? } la pone o la cambia.
  if (resource === 'delete-key' && name === undefined) {
    if (method === 'GET') return sendJson(res, 200, await app.deleteEverywhere.keyStatus());
    if (method === 'POST') {
      const body = await readJson(req);
      await app.deleteEverywhere.setKey({ key: field(body, 'key'), current: typeof body['current'] === 'string' ? body['current'] : undefined });
      return send(res, 204, 'text/plain; charset=utf-8', '');
    }
    throw new HttpError(405, 'Método no permitido.');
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
  return NEXT;
}
