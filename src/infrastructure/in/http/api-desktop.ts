import { type ApiRequest, field, HttpError, NEXT, readJson, send, sendJson } from './http-io.ts';

// Rutas de la app de escritorio: sus cuentas, arranque, ventana, enlaces, actualizaciones, salir, ajustes e información.
export async function desktopRoutes(r: ApiRequest): Promise<typeof NEXT | void> {
  const { app, options, req, res, method, resource, name, action } = r;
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
    const desktop = options.desktop;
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
    if (!options.settings) throw new HttpError(404, 'No disponible.');
    return sendJson(res, 200, await options.settings());
  }
  // Puesta al día ahora, consultando también las plataformas: devuelve la vuelta terminada.
  if (resource === 'reconcile' && name === undefined) {
    if (method !== 'POST') throw new HttpError(405, 'Método no permitido.');
    await app.reconcile.execute({ pollPlatforms: true });
    return sendJson(res, 200, app.reconcile.lastRun());
  }
  if (resource === 'info' && name === undefined) {
    if (method !== 'GET') throw new HttpError(405, 'Método no permitido.');
    return sendJson(res, 200, options.info ?? { version: '', local: false, storage: '' });
  }
  return NEXT;
}
