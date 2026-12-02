import { type ApiRequest, field, HttpError, NEXT, readJson, send, sendJson } from './http-io.ts';

// Rutas de este ordenador (solo con Minigit en local): proyectos, carpetas, descargas, carpeta de trabajo y firma de git.
export async function localRoutes(r: ApiRequest): Promise<typeof NEXT | void> {
  const { app, req, res, method, resource, name, action, url } = r;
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
        case 'branches':
          return sendJson(res, 200, await p.branches({ path }));
        case 'switch-branch':
          return sendJson(res, 200, await p.switchBranch({ path, branch: field(body, 'branch'), carry: body['carry'] === true }));
        case 'create-branch':
          return sendJson(res, 200, await p.createBranch({ path, name: field(body, 'name'), from: typeof body['from'] === 'string' ? body['from'] : undefined }));
        case 'merge-preview':
          return sendJson(res, 200, await p.mergePreview({ path, branch: field(body, 'branch') }));
        case 'merge':
          return sendJson(res, 200, await p.merge({ path, branch: field(body, 'branch'), keepConflicts: body['keepConflicts'] === true }));
        case 'abort-merge':
          return sendJson(res, 200, await p.abortMerge({ path }));
        case 'delete-branch':
          return sendJson(res, 200, await p.deleteBranch({ path, name: field(body, 'name'), force: body['force'] === true }));
        case 'diff':
          return sendJson(res, 200, await p.diff({ path, file: field(body, 'file') }));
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
  return NEXT;
}
