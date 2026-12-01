// Un proyecto de este equipo: su estado frente al remoto y las acciones de cada día (traer, guardar y subir,
// descartar, ignorar). Solo con Minigit en local.
import { api, busy, esc, plural, toast } from '../core.js';

const CODE = { M: 'Modificado', A: 'Añadido', D: 'Borrado', R: 'Renombrado', C: 'Copiado', '??': 'Nuevo', U: 'En conflicto', T: 'Tipo cambiado' };
const label = (code) => CODE[code] ?? CODE[code[0]] ?? code;

export async function projectPage({ query }, view) {
  const path = query.get('ruta') ?? '';
  const post = (action, extra = {}) => api('POST', `/api/local/project/${action}`, { path, ...extra });
  let s = await post('status');
  let who = await api('POST', '/api/local/identity/project', { path });
  const name = path.split(/[\\/]/).filter(Boolean).pop() ?? path;

  const paint = () => {
    const tracked = s.changes.filter((c) => c.code !== '??').length;
    view.innerHTML = `
      <nav class="crumbs" aria-label="Ruta"><a href="#/equipo">Este equipo</a> <span aria-hidden="true">/</span> <span>${esc(name)}</span></nav>
      <div class="repo-head">
        <div>
          <h2>${esc(name)} ${s.branch ? `<code>${esc(s.branch)}</code>` : ''}</h2>
          <p class="muted desc path">${esc(path)}${s.upstream ? ` · sigue a <code>${esc(s.upstream)}</code>` : ' · sin rama remota'}</p>
        </div>
        <div class="actions"><button data-act="refresh">Actualizar</button></div>
      </div>
      ${s.offline ? '<p class="note">No se pudo consultar el remoto: es el último estado conocido.</p>' : ''}
      <div class="repo-layout">
        <div class="col">
          <div class="card">
            <h3>Cambios sin guardar <span class="muted small">${s.changes.length}</span></h3>
            ${
              s.changes.length
                ? `<ul class="people-list">${s.changes
                    .map(
                      (c) => `
                  <li>
                    <label class="choice grow"><input type="checkbox" name="pick" value="${esc(c.file)}"> <span><span class="badge ${c.code === '??' ? 'ok' : c.code === 'D' ? 'err' : 'neutral'}">${label(c.code)}</span> ${esc(c.from ? `${c.from} → ${c.file}` : c.file)}</span></label>
                    <button class="danger subtle small" data-discard="${esc(c.file)}">Descartar</button>
                  </li>`,
                    )
                    .join('')}</ul>
                  <div class="actions spaced-top">
                    <button class="small" data-act="ignore">Ignorar los marcados en este equipo</button>
                    <button class="danger subtle small" data-act="discard-all">Descartar todo</button>
                  </div>`
                : '<p class="muted">Todo guardado.</p>'
            }
          </div>
          <div class="card">
            <h3>Guardar y subir</h3>
            <form id="publish-form">
              ${s.changes.length ? `<label>¿Qué has cambiado? <small>${plural(s.changes.length, 'archivo')}${tracked < s.changes.length ? `, ${s.changes.length - tracked} nuevos` : ''}</small><textarea name="message" rows="3" required maxlength="5000"></textarea></label>` : ''}
              <div class="modal-actions">
                <button type="submit" class="primary" ${s.changes.length || s.ahead ? '' : 'disabled'}>${s.changes.length ? 'Guardar y subir' : s.ahead ? `Subir ${plural(s.ahead, 'commit')}` : 'Nada que subir'}</button>
              </div>
            </form>
          </div>
        </div>
        <div class="col">
          <div class="card">
            <h3>Por traer <span class="muted small">${s.behind}</span></h3>
            ${s.behind ? `<ul class="history">${s.incoming.map((x) => `<li>${esc(x)}</li>`).join('')}</ul><div class="actions spaced-top"><button class="primary" data-act="pull">Traer cambios</button></div>` : '<p class="muted">Al día con el remoto.</p>'}
          </div>
          <div class="card">
            <h3>Identidad</h3>
            <p class="small">Los commits de este proyecto salen como <strong>${esc(who.effective.name || '(sin nombre)')}</strong> &lt;${esc(who.effective.email || 'sin correo')}&gt;.</p>
            <form id="identity-form">
              <p class="muted small">${who.own.name || who.own.email ? 'Tiene una identidad propia.' : 'Usa la de su carpeta (<a href="#/equipo/identidad">por carpeta</a>) o tu firma de <a href="#/ajustes">Ajustes</a>.'} Deja un campo vacío para heredarlo.</p>
              <label>Nombre propio <input name="name" maxlength="100" value="${esc(who.own.name)}"></label>
              <label>Correo propio <input name="email" type="email" maxlength="200" value="${esc(who.own.email)}"></label>
              <div class="modal-actions"><button type="submit">Guardar identidad</button></div>
            </form>
          </div>
          <div class="card">
            <h3>Por subir <span class="muted small">${s.ahead}</span></h3>
            ${s.ahead ? `<ul class="history">${s.outgoing.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : '<p class="muted">No hay commits sin subir.</p>'}
          </div>
        </div>
      </div>`;
  };
  paint();

  const run = (btn, work, done) =>
    busy(btn, async () => {
      s = await work();
      paint();
      if (done) toast(done);
    });
  view.onclick = (e) => {
    const discard = e.target.closest('[data-discard]');
    if (discard) {
      if (!confirm(`¿Descartar los cambios de ${discard.dataset.discard}? No se pueden recuperar.`)) return;
      return void run(discard, () => post('discard', { file: discard.dataset.discard }), 'Cambios descartados');
    }
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    switch (btn.dataset.act) {
      case 'refresh':
        return void run(btn, () => post('status'));
      case 'pull':
        return void run(btn, () => post('pull'), 'Cambios traídos');
      case 'discard-all':
        if (!confirm('¿Descartar todos los cambios sin guardar? No se pueden recuperar.')) return;
        return void run(btn, () => post('discard'), 'Todos los cambios descartados');
      case 'ignore': {
        const files = [...view.querySelectorAll('input[name="pick"]:checked')].map((i) => i.value);
        if (!files.length) return toast('Marca los archivos que no quieres subir nunca.', true);
        return void run(btn, () => post('ignore', { files }), `${plural(files.length, 'archivo')} ignorado${files.length === 1 ? '' : 's'} en este equipo`);
      }
    }
  };
  view.onsubmit = (e) => {
    if (e.target.id === 'identity-form') {
      e.preventDefault();
      const body = Object.fromEntries(new FormData(e.target));
      return void busy(e.target.querySelector('[type=submit]'), async () => {
        who = await api('POST', '/api/local/identity/set-project', { path, ...body });
        paint();
        toast('Identidad del proyecto guardada');
      });
    }
    if (e.target.id !== 'publish-form') return;
    e.preventDefault();
    const message = String(new FormData(e.target).get('message') ?? '');
    void run(e.target.querySelector('[type=submit]'), () => post('publish', { message }), 'Subido');
  };
}
