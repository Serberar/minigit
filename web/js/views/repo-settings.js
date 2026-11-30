// Ajustes del repositorio en todas las plataformas del espejo a la vez (en la pestaña Configuración).
import { api, busy, esc, mirrorPath, toast } from '../core.js';

export async function renderRepoSettings(m, el, reload) {
  const [s, refs] = await Promise.all([api('GET', `${mirrorPath(m.name)}/settings`), api('GET', `${mirrorPath(m.name)}/refs`).catch(() => ({ branches: [] }))]);
  const known = s.platforms.find((p) => p.settings)?.settings ?? null;
  const yes = '<span class="badge neutral">Sí</span>';
  const rows = s.platforms
    .map((p) =>
      p.settings
        ? `<tr>
            <th scope="row">${esc(p.label)}</th>
            <td>${p.settings.webUrl ? `<a href="${esc(p.settings.webUrl)}" target="_blank" rel="noopener noreferrer">${esc(p.settings.fullName)}</a>` : esc(p.settings.fullName)}</td>
            <td>${p.settings.private ? 'Privado' : 'Público'}</td>
            <td>${p.settings.archived ? yes : 'No'}</td>
            <td>${esc(p.settings.defaultBranch ?? '')}</td>
            <td class="muted">${esc(p.settings.description)}</td>
          </tr>`
        : `<tr><th scope="row">${esc(p.label)}</th><td colspan="5" class="muted">${esc(p.error)}</td></tr>`,
    )
    .join('');
  const branchOptions = refs.branches.map((b) => `<option value="${esc(b.name)}" ${b.name === s.defaultBranch ? 'selected' : ''}>${esc(b.name)}</option>`).join('');
  el.innerHTML = `
    <div class="card">
      <h3>Repositorio en las plataformas</h3>
      <p class="muted">Los cambios se hacen en todas las plataformas del espejo a la vez. Cada una da su resultado.</p>
      <div class="table-wrap">
        <table class="data-table">
          <thead><tr><th>Plataforma</th><th>Repositorio</th><th>Visibilidad</th><th>Archivado</th><th>Rama por defecto</th><th>Descripción</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
      ${
        known
          ? `<form id="repo-settings-form" class="settings-form">
              <label>Nombre del repositorio <input name="name" value="${esc(known.name)}" maxlength="100" autocomplete="off"></label>
              <label>Descripción <input name="description" value="${esc(known.description)}" maxlength="350" autocomplete="off"></label>
              <label>Visibilidad
                <select name="visibility"><option value="">Sin cambios</option><option value="private">Privado</option><option value="public">Público</option></select></label>
              <label>Archivado
                <select name="archived"><option value="">Sin cambios</option><option value="true">Archivar (solo lectura)</option><option value="false">Desarchivar</option></select></label>
              <label>Rama por defecto <select name="defaultBranch">${branchOptions || `<option value="">${esc(s.defaultBranch ?? '')}</option>`}</select></label>
              <div class="modal-actions"><button type="submit" class="primary">Aplicar en todas</button></div>
            </form>`
          : '<p class="note">No se pueden cambiar los ajustes: ninguna plataforma deja leerlos (falta el token o no tiene permiso).</p>'
      }
    </div>`;
  const form = el.querySelector('#repo-settings-form');
  if (!form) return;
  form.onsubmit = (e) => {
    e.preventDefault();
    e.stopPropagation();
    const data = new FormData(form);
    // Solo lo que cambia.
    const body = {};
    const name = String(data.get('name') ?? '').trim();
    const description = String(data.get('description') ?? '');
    if (name && name !== known.name) body.name = name;
    if (description !== known.description) body.description = description;
    if (data.get('visibility')) body.private = data.get('visibility') === 'private';
    if (data.get('archived')) body.archived = data.get('archived') === 'true';
    const branch = String(data.get('defaultBranch') ?? '');
    if (branch && branch !== s.defaultBranch) body.defaultBranch = branch;
    if (Object.keys(body).length === 0) return toast('No has cambiado nada.');
    if (body.name && !confirm(`El repositorio pasará a llamarse ${body.name} en todas las plataformas. Las direcciones antiguas dejarán de funcionar en algunas. ¿Seguir?`)) return;
    void busy(form.querySelector('[type=submit]'), async () => {
      const r = await api('PUT', `${mirrorPath(m.name)}/settings`, body);
      const failed = r.outcomes.filter((o) => o.result !== 'ok');
      toast(failed.length === 0 ? 'Cambiado en todas las plataformas' : `No se pudo en ${failed.map((o) => `${o.label}: ${o.detail}`).join(' · ')}`, failed.length > 0);
      await reload();
    });
  };
}
