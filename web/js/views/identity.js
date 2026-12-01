// Identidad por carpeta (solo con Minigit en local): con qué nombre y correo se hacen los commits de los proyectos
// de una carpeta. La identidad general (tu firma) está en Ajustes.
import { api, busy, esc, openModal, toast } from '../core.js';

export async function identityPage(_params, view) {
  let data = await api('GET', '/api/local/identity');
  const post = (action, body) => api('POST', `/api/local/identity/${action}`, body);

  const paint = () => {
    view.innerHTML = `
      <nav class="crumbs" aria-label="Ruta"><a href="#/equipo">Este equipo</a> <span aria-hidden="true">/</span> <span>Identidad por carpeta</span></nav>
      <div class="intro">
        <div><h2>Identidad por carpeta</h2><p>Todos los proyectos dentro de una carpeta firman sus commits con esa identidad (por ejemplo, la del trabajo en tu carpeta de trabajo). En el resto se usa tu firma de <a href="#/ajustes">Ajustes</a>: <strong>${esc(data.global.name || 'sin nombre')}</strong> ${data.global.email ? `&lt;${esc(data.global.email)}&gt;` : ''}.</p></div>
        <div class="actions"><button class="primary" data-act="add-folder">Añadir carpeta</button></div>
      </div>
      <div class="card">
        ${
          data.folders.length
            ? `<ul class="people-list">${data.folders
                .map(
                  (f) => `<li><span class="grow"><strong class="path">${esc(f.folder)}</strong><br><span class="muted small">${esc(f.name)} &lt;${esc(f.email)}&gt;</span></span>
                    <button class="small" data-edit-folder="${esc(f.folder)}">Cambiar</button>
                    <button class="danger subtle small" data-remove-folder="${esc(f.folder)}">Quitar</button></li>`,
                )
                .join('')}</ul>`
            : '<p class="muted">Ninguna carpeta tiene una identidad propia: todos tus proyectos usan tu firma de Ajustes.</p>'
        }
      </div>`;
  };
  paint();

  const update = async (work, done) => {
    data = await work();
    paint();
    if (done) toast(done);
  };

  const folderForm = (folder = null) => {
    const f = folder ? data.folders.find((x) => x.folder === folder) : null;
    openModal(
      `<h3>${f ? 'Cambiar identidad de la carpeta' : 'Identidad para una carpeta'}</h3>
      <form>
        <label>Carpeta <small>ruta completa; también vale para todo lo que haya dentro</small><input name="folder" required value="${esc(f?.folder ?? '')}" ${f ? 'readonly' : ''} placeholder="C:\\Users\\yo\\trabajo"></label>
        <label>Nombre <input name="name" required maxlength="100" value="${esc(f?.name ?? data.global.name)}"></label>
        <label>Correo <input name="email" type="email" required maxlength="200" value="${esc(f?.email ?? '')}"></label>
        <div class="modal-actions"><button type="button" data-action="close">Cancelar</button><button type="submit" class="primary">Guardar</button></div>
      </form>`,
      { onSubmit: (fd) => update(() => post('folder', Object.fromEntries(fd)), 'Identidad de la carpeta guardada') },
    );
  };

  view.onclick = (e) => {
    const t = (sel) => e.target.closest(sel);
    let btn;
    if ((btn = t('[data-edit-folder]'))) return folderForm(btn.dataset.editFolder);
    if ((btn = t('[data-remove-folder]'))) {
      if (!confirm(`¿Quitar la identidad de ${btn.dataset.removeFolder}? Sus proyectos volverán a usar tu firma de Ajustes.`)) return;
      return void busy(btn, () => update(() => post('remove-folder', { folder: btn.dataset.removeFolder }), 'Identidad quitada'));
    }
    if (t('[data-act="add-folder"]')) return folderForm();
  };
}
