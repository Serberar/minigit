// Identidad de git y claves SSH de este equipo (solo con Minigit en local): con qué nombre y correo se hacen
// los commits (global, por carpeta) y una clave SSH por cuenta.
import { api, busy, esc, openModal, toast } from '../core.js';

export async function identityPage(_params, view) {
  let data = await api('GET', '/api/local/identity');
  const post = (action, body) => api('POST', `/api/local/identity/${action}`, body);

  const paint = () => {
    view.innerHTML = `
      <nav class="crumbs" aria-label="Ruta"><a href="#/equipo">Este equipo</a> <span aria-hidden="true">/</span> <span>Identidad y claves SSH</span></nav>
      <div class="intro">
        <div><h2>Identidad y claves SSH</h2><p>Con qué nombre y correo firma git tus commits, y con qué clave se conecta a cada cuenta.</p></div>
      </div>
      <div class="repo-layout">
        <div class="col">
          <div class="card">
            <h3>Identidad global</h3>
            <p class="muted small">La que usa git en cualquier proyecto que no tenga otra.</p>
            <form id="global-form">
              <label>Nombre <input name="name" required maxlength="100" value="${esc(data.global.name)}" autocomplete="name"></label>
              <label>Correo <input name="email" type="email" required maxlength="200" value="${esc(data.global.email)}" autocomplete="email"></label>
              <div class="modal-actions"><button type="submit" class="primary">Guardar</button></div>
            </form>
          </div>
          <div class="card">
            <h3>Por carpeta <span class="muted small">${data.folders.length}</span></h3>
            <p class="muted small">Todos los proyectos dentro de una carpeta usan esa identidad (por ejemplo, la del trabajo en tu carpeta de trabajo).</p>
            ${
              data.folders.length
                ? `<ul class="people-list">${data.folders
                    .map(
                      (f) => `<li><span class="grow"><strong class="path">${esc(f.folder)}</strong><br><span class="muted small">${esc(f.name)} &lt;${esc(f.email)}&gt;</span></span>
                        <button class="small" data-edit-folder="${esc(f.folder)}">Cambiar</button>
                        <button class="danger subtle small" data-remove-folder="${esc(f.folder)}">Quitar</button></li>`,
                    )
                    .join('')}</ul>`
                : '<p class="muted">Ninguna.</p>'
            }
            <div class="actions spaced-top"><button class="small" data-act="add-folder">Añadir carpeta</button></div>
          </div>
        </div>
        <div class="col">
          <div class="card">
            <h3>Claves SSH <span class="muted small">${data.keys.length}</span></h3>
            <p class="muted small">Una clave por cuenta, con un alias: en la dirección del repositorio se pone el alias en lugar del servidor, y git usa esa clave.</p>
            ${
              data.keys.length
                ? `<ul class="people-list keys">${data.keys
                    .map(
                      (k) => `<li><div class="grow">
                          <strong>${esc(k.alias)}</strong> <span class="muted small">→ ${esc(k.host)}</span>
                          <p class="muted small">Dirección: <code>${esc(k.cloneExample)}</code></p>
                          ${k.publicKey ? `<code class="key-text">${esc(k.publicKey)}</code>` : `<p class="note">Falta el archivo ${esc(k.keyFile)}.pub</p>`}
                          <div class="actions spaced-top">
                            ${k.publicKey ? `<button class="small" data-copy="${esc(k.publicKey)}">Copiar clave pública</button>` : ''}
                            ${k.publicKey ? `<button class="small" data-upload="${esc(k.alias)}">Subir a una cuenta</button>` : ''}
                            <button class="small" data-test="${esc(k.alias)}">Probar conexión</button>
                            <button class="danger subtle small" data-remove-key="${esc(k.alias)}">Quitar</button>
                          </div>
                        </div></li>`,
                    )
                    .join('')}</ul>`
                : '<p class="muted">Todavía no hay claves creadas desde Minigit.</p>'
            }
            <div class="actions spaced-top"><button class="primary small" data-act="new-key">Nueva clave</button></div>
          </div>
        </div>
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

  const newKey = () => {
    const options = data.platforms.map((p) => `<option value="${esc(p.host)}">${esc(p.label)} (${esc(p.host)})</option>`).join('');
    openModal(
      `<h3>Nueva clave SSH</h3>
      <form>
        <label>Alias <small>un nombre corto para la cuenta, por ejemplo "trabajo"</small><input name="alias" required maxlength="40" pattern="[a-zA-Z0-9][a-zA-Z0-9._\\-]*" autocomplete="off"></label>
        <label>Servidor <small>con :puerto si no es el 22</small><input name="host" required list="known-hosts" value="${esc(data.platforms[0]?.host ?? '')}"><datalist id="known-hosts">${options}</datalist></label>
        <label>Correo <small>va como comentario de la clave</small><input name="email" type="email" required value="${esc(data.global.email)}"></label>
        <p class="muted small">Se crea una clave ed25519 nueva en tu carpeta .ssh y su alias en .ssh/config (en un bloque propio; lo demás no se toca).</p>
        <div class="modal-actions"><button type="button" data-action="close">Cancelar</button><button type="submit" class="primary">Crear clave</button></div>
      </form>`,
      { onSubmit: (fd) => update(() => post('key', Object.fromEntries(fd)), 'Clave creada') },
    );
  };

  const upload = (alias) => {
    const usable = data.platforms.filter((p) => p.canUpload);
    if (!usable.length) return toast('Ninguna plataforma tiene token: copia la clave y añádela a mano en tu cuenta.', true);
    openModal(
      `<h3>Subir la clave ${esc(alias)}</h3>
      <form>
        <label>Cuenta <select name="platform">${usable.map((p) => `<option value="${esc(p.platform)}">${esc(p.label)}</option>`).join('')}</select></label>
        <p class="muted small">Se añade la clave pública a la cuenta del token de esa plataforma. El token necesita permiso para añadir claves públicas.</p>
        <div class="modal-actions"><button type="button" data-action="close">Cancelar</button><button type="submit" class="primary">Subir</button></div>
      </form>`,
      {
        onSubmit: async (fd) => {
          const r = await post('upload-key', { alias, platform: fd.get('platform') });
          toast(`Clave añadida a ${r.label}`);
        },
      },
    );
  };

  view.onclick = (e) => {
    const t = (sel) => e.target.closest(sel);
    let btn;
    if ((btn = t('[data-copy]'))) return void navigator.clipboard?.writeText(btn.dataset.copy).then(() => toast('Copiada'));
    if ((btn = t('[data-upload]'))) return upload(btn.dataset.upload);
    if ((btn = t('[data-edit-folder]'))) return folderForm(btn.dataset.editFolder);
    if ((btn = t('[data-remove-folder]'))) {
      if (!confirm(`¿Quitar la identidad de ${btn.dataset.removeFolder}? Sus proyectos volverán a usar la global.`)) return;
      return void busy(btn, () => update(() => post('remove-folder', { folder: btn.dataset.removeFolder }), 'Identidad quitada'));
    }
    if ((btn = t('[data-remove-key]'))) {
      if (!confirm(`¿Quitar el alias ${btn.dataset.removeKey}? Los archivos de la clave se quedan en tu carpeta .ssh.`)) return;
      return void busy(btn, () => update(() => post('remove-key', { alias: btn.dataset.removeKey }), 'Alias quitado'));
    }
    if ((btn = t('[data-test]'))) {
      const alias = btn.dataset.test;
      return void busy(btn, async () => {
        const r = await post('test-key', { alias });
        toast(r.ok ? `Conecta: ${r.message}` : `No conecta: ${r.message}`, !r.ok);
      });
    }
    if ((btn = t('[data-act]'))) {
      if (btn.dataset.act === 'add-folder') return folderForm();
      if (btn.dataset.act === 'new-key') return newKey();
    }
  };
  view.onsubmit = (e) => {
    if (e.target.id !== 'global-form') return;
    e.preventDefault();
    void busy(e.target.querySelector('[type=submit]'), () => update(() => post('global', Object.fromEntries(new FormData(e.target))), 'Identidad global guardada'));
  };
}
