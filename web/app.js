'use strict';

// Interfaz web de Minigit: solo habla con la API HTTP del servidor.
// No conoce ninguna plataforma: los conectores y sus nombres llegan de la API.

const $ = (sel) => document.querySelector(sel);
const modal = $('#modal');
const modalBody = $('#modal-body');

const STATUS = {
  in_sync: { label: 'Sincronizado', cls: 'ok' },
  pending: { label: 'Pendiente', cls: 'warn' },
  diverged: { label: 'Divergencia', cls: 'err' },
  new: { label: 'Sin cambios', cls: 'neutral' },
};
const RESULT = { ok: 'ok', rejected: 'rechazado', failed: 'falló' };
const RESULT_CLS = { ok: 'ok', rejected: 'err', failed: 'warn' };
const KIND = { push: 'Push', retry: 'Reintento', migration: 'Primera migración', resolution: 'Resolución' };
const SEVERITY = { diverged: 3, pending: 2, in_sync: 1, new: 0 };

let current = null; // nombre del espejo abierto
let connectors = [];
let openMirrorData = [null, []]; // [espejo abierto, webhooks]

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

const short = (sha) => (sha ? sha.slice(0, 7) : '');

async function api(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && !url.startsWith('/api/session')) {
    showLogin();
    throw new Error('Inicia sesión con el token de acceso.');
  }
  if (!res.ok) throw new Error(data.error || `Error ${res.status}`);
  return data;
}

/* ---------- Sesión ---------- */

function showLogin() {
  current = null;
  modal.open && modal.close();
  showView('login');
  document.querySelector('header nav').hidden = true;
  $('#logout').hidden = true;
  $('#test-notify').hidden = true;
  $('#login-form input').focus();
}

function showApp() {
  document.querySelector('header nav').hidden = false;
  $('#logout').hidden = false;
  $('#test-notify').hidden = false;
  showView('mirrors');
  loadMirrors();
}

$('#login-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const form = e.target;
  const token = String(new FormData(form).get('token') ?? '');
  busy(form.querySelector('[type=submit]'), async () => {
    await api('POST', '/api/session', { token });
    form.reset();
    showApp();
  });
});

$('#logout').addEventListener('click', async () => {
  await api('DELETE', '/api/session').catch(() => undefined);
  showLogin();
});

async function start() {
  try {
    const { authenticated } = await api('GET', '/api/session');
    authenticated ? showApp() : showLogin();
  } catch (err) {
    toast(err.message, true);
  }
}

let toastTimer;
function toast(msg, isError = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = 'show' + (isError ? ' err' : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.className = ''), isError ? 6000 : 3000);
}

// Deshabilita el botón mientras corre la acción y muestra los errores en un aviso.
async function busy(btn, fn) {
  const old = btn.textContent;
  btn.disabled = true;
  btn.textContent = 'Un momento…';
  try {
    return await fn();
  } catch (err) {
    toast(err.message, true);
  } finally {
    btn.disabled = false;
    btn.textContent = old;
  }
}

function badge(status) {
  const s = STATUS[status] ?? STATUS.new;
  return `<span class="badge ${s.cls}">${s.label}</span>`;
}

function overallStatus(mirror) {
  const worst = mirror.branches.reduce((w, b) => (SEVERITY[b.status] > SEVERITY[w] ? b.status : w), 'new');
  // Una rama con commits sin replicar cuenta como pendiente.
  return SEVERITY[worst] < SEVERITY.pending && mirror.branches.some((b) => b.outdated) ? 'pending' : worst;
}

const outdatedBadge = '<span class="badge warn">Sin replicar</span>';

function showView(id) {
  document.querySelectorAll('.view').forEach((el) => el.classList.remove('active'));
  $('#' + id).classList.add('active');
  window.scrollTo(0, 0);
}

/* ---------- Lista de espejos ---------- */

async function loadMirrors() {
  const list = $('#mirror-list');
  try {
    const mirrors = await api('GET', '/api/mirrors');
    if (mirrors.length === 0) {
      list.innerHTML = `
        <div class="card empty">
          <p>Todavía no tienes espejos. Crea uno para empezar a replicar tus push.</p>
          <button class="primary" data-action="add">+ Nuevo espejo</button>
        </div>`;
      return;
    }
    list.innerHTML = mirrors.map(mirrorCard).join('');
  } catch (err) {
    list.innerHTML = `<div class="result err">${esc(err.message)}</div>`;
  }
}

function mirrorCard(m) {
  const branches = m.branches.length;
  return `
    <div class="card account">
      <div class="card-head">
        <div class="grow">
          <h3>${esc(m.name)} ${badge(overallStatus(m))}</h3>
          <div class="muted">${branches === 0 ? 'Aún no ha sincronizado ninguna rama' : `${branches} rama${branches === 1 ? '' : 's'}`}</div>
        </div>
      </div>
      ${targetRows(m)}
      <div class="acc-foot">
        <button class="primary" data-action="open" data-name="${esc(m.name)}">Ver espejo</button>
      </div>
    </div>`;
}

function targetRows(m) {
  return m.targets
    .map(
      (t) => `
      <div class="acc-row">
        <div class="grow">
          <div class="label">${esc(t.label)}</div>
          <div class="path">${esc(t.remote)}</div>
        </div>
      </div>`,
    )
    .join('');
}

/* ---------- Página de un espejo ---------- */

async function openMirror(name) {
  current = name;
  showView('mirror-page');
  await loadMirror();
}

async function loadMirror() {
  const body = $('#mirror-body');
  try {
    const [m, hooks] = (openMirrorData = await Promise.all([
      api('GET', `/api/mirrors/${encodeURIComponent(current)}`),
      api('GET', `/api/mirrors/${encodeURIComponent(current)}/webhooks`).catch(() => []),
    ]));
    const pushUrl = /\s/.test(m.pushUrl) ? `"${m.pushUrl}"` : m.pushUrl;
    body.innerHTML = `
      <div class="repo-head">
        <div>
          <h2>${esc(m.name)} ${badge(overallStatus(m))}</h2>
          <p class="muted desc">Creado el ${esc(new Date(m.createdAt).toLocaleString('es-ES'))}</p>
        </div>
        <div class="actions">
          ${m.branches.some((b) => b.outdated) ? '<button class="primary" data-action="sync">Sincronizar</button>' : ''}
          <button data-action="edit-mirror">Plataformas</button>
          <button data-action="rename-mirror">Renombrar</button>
          <button class="danger" data-action="delete-mirror">Borrar</button>
        </div>
      </div>
      <div class="repo-layout">
        <div class="col">
          ${m.branches.length === 0 ? migrationCard(m) : m.branches.map(branchCard).join('')}
        </div>
        <div class="col">
          <div class="card">
            <h3>Cómo subir cambios</h3>
            <p class="muted">Añade Minigit como remoto en tu proyecto y haz push ahí. Minigit lo replica en todas las plataformas y te muestra el resultado en la propia salida de git.</p>
            <div class="cmd">git remote add minigit ${esc(pushUrl)}
git push minigit main</div>
          </div>
          <div class="card">
            <h3>Plataformas</h3>
            ${targetRows(m)}
            <div class="acc-foot">
              <button data-action="tags">Reenviar etiquetas</button>
              <button data-action="delete-tag">Borrar etiqueta</button>
            </div>
          </div>
          ${webhooksCard(hooks)}
        </div>
      </div>`;
  } catch (err) {
    body.innerHTML = `<div class="result err">${esc(err.message)}</div>`;
  }
}

// Lo que hay que configurar en cada plataforma para que avise a Minigit de los push hechos directamente en ella.
function webhooksCard(hooks) {
  if (!hooks.length) return '';
  const rows = hooks
    .map(
      (h) => `
      <div class="acc-row">
        <div class="grow">
          <div class="label">${esc(h.label)}</div>
          <div class="path">${esc(h.url)}</div>
          <div class="small">Secreto: <code class="secret" data-secret="${esc(h.secret)}">••••••••</code>
            <button class="link" data-action="reveal">Mostrar</button></div>
        </div>
      </div>`,
    )
    .join('');
  return `
    <div class="card">
      <h3>Avisos de las plataformas</h3>
      <p class="muted">Para que un push hecho directamente en una plataforma llegue a las demás, cada plataforma necesita un webhook de push con esta dirección y su secreto (tipo de contenido JSON). Minigit puede crearlos por ti.</p>
      ${rows}
      <div class="acc-foot">
        <button data-action="configure-webhooks">Configurarlos automáticamente</button>
      </div>
    </div>`;
}

function migrationCard(m) {
  const options = m.targets.map((t) => `<option value="${esc(t.platform)}">${esc(t.label)}</option>`).join('');
  return `
    <div class="card">
      <h3>Primera migración</h3>
      <p class="muted">Si el proyecto ya existe en una de las plataformas, Minigit trae todas sus ramas y etiquetas y las copia en las demás, sin sobrescribir nada. Así cada rama empieza con su referencia común.</p>
      <p class="muted">Si el proyecto es nuevo, sáltate este paso y haz tu primer push a Minigit.</p>
      <form id="migrate" class="inline-form">
        <select name="source" aria-label="Plataforma de origen">${options}</select>
        <button type="submit" class="primary">Migrar desde aquí</button>
      </form>
    </div>`;
}

function outcomeList(outcomes) {
  return `<ul class="outcomes">${outcomes
    .map(
      (o) => `
      <li>
        <span class="platform">${esc(o.label)}</span>
        <span class="badge ${RESULT_CLS[o.result]}">${RESULT[o.result]}</span>
        ${o.result === 'ok' ? '' : `<span class="detail">${esc(o.detail)}</span>`}
      </li>`,
    )
    .join('')}</ul>`;
}

function branchCard(b) {
  const base = b.base ? `<code class="sha">${short(b.base)}</code>` : '<span class="muted">ninguno todavía</span>';
  let pending = '';
  if (b.pending) {
    const failed = b.pending.outcomes
      .filter((o) => o.result !== 'ok')
      .map((o) => o.label)
      .join(', ');
    const note =
      b.status === 'diverged'
        ? `${esc(failed)} tiene commits que Minigit no tiene. No se ha sobrescrito nada: elige con qué versión quedarte, o resuélvelo tú y reintenta.`
        : `No se pudo replicar en ${esc(failed)}. Reinténtalo, o vuelve al commit de referencia y rehaz el cambio.`;
    pending = `
      <p class="note">Cambio <code class="sha">${short(b.pending.commit)}</code> pendiente. ${note}</p>
      ${outcomeList(b.pending.outcomes)}
      <div class="actions spaced-top">
        <button class="primary" data-action="retry" data-branch="${esc(b.branch)}">Reintentar en ${esc(failed)}</button>
        ${b.status === 'diverged' ? `<button data-action="resolve" data-branch="${esc(b.branch)}">Resolver divergencia</button>` : ''}
      </div>`;
  }
  const history = b.history.length
    ? `<details class="more">
        <summary>Historial (${b.history.length})</summary>
        <ul class="history">${b.history.map(historyItem).join('')}</ul>
      </details>`
    : '';
  return `
    <div class="card branch">
      <div class="branch-head">
        <h3>${esc(b.branch)} ${b.status === 'new' && b.outdated ? '' : badge(b.status)} ${b.outdated ? outdatedBadge : ''}</h3>
        <span class="muted">Referencia común: ${base}</span>
      </div>
      <div class="actions spaced-top"><button class="danger" data-action="delete-branch" data-branch="${esc(b.branch)}">Borrar rama</button></div>
      ${pending}
      ${history}
    </div>`;
}

function historyItem(e) {
  const when = new Date(e.at).toLocaleString('es-ES');
  const results = e.outcomes.map((o) => `${o.label} ${RESULT[o.result]}`).join(' · ');
  return `<li><code class="sha">${short(e.commit)}</code> ${badge(e.status)} <span>${KIND[e.kind] ?? e.kind}</span> <span class="muted">${esc(results)} · ${esc(when)}</span></li>`;
}

/* ---------- Nuevo espejo ---------- */

async function openNewMirror() {
  try {
    connectors = await api('GET', '/api/connectors');
  } catch (err) {
    return toast(err.message, true);
  }
  const manual = connectors
    .map(
      (c) => `
      <label>${esc(c.label)} ${c.configured ? '' : '<span class="badge neutral">sin credenciales</span>'}
        <input name="remote:${esc(c.id)}" placeholder="${esc(c.urlExample)}" autocomplete="off">
      </label>`,
    )
    .join('');
  const automatic = connectors
    .map(
      (c) => `
      <div class="auto-platform">
        <label class="choice"><input type="checkbox" name="auto:${esc(c.id)}" ${c.configured ? 'checked' : 'disabled'}>
          ${esc(c.label)} ${c.configured ? '' : '<span class="badge neutral">sin credenciales</span>'}</label>
        <input name="owner:${esc(c.id)}" placeholder="Cuenta u organización (vacío: la del token)" autocomplete="off" ${c.configured ? '' : 'disabled'}>
      </div>`,
    )
    .join('');
  modalBody.innerHTML = `
    <h2>Nuevo espejo</h2>
    <p class="muted">Minigit creará un repositorio local al que harás push, y lo replicará en al menos dos plataformas.</p>
    <form id="new-mirror">
      <label>Nombre
        <small>Letras, números, punto, guion o guion bajo.</small>
        <input name="name" required maxlength="64" placeholder="mi-proyecto" autocomplete="off">
      </label>
      <label class="choice"><input type="radio" name="mode" value="auto" checked> Crear los repositorios por mí</label>
      <label class="choice"><input type="radio" name="mode" value="manual"> Usar repositorios que ya existen</label>
      <div id="mode-auto">
        ${automatic}
        <label class="choice"><input type="checkbox" name="private" checked> Repositorios privados</label>
      </div>
      <div id="mode-manual" hidden>${manual}</div>
      <div class="modal-actions">
        <button type="button" data-action="close">Cancelar</button>
        <button type="submit" class="primary">Crear espejo</button>
      </div>
    </form>`;
  modal.showModal();
  modalBody.querySelector('input').focus();
}

modalBody.addEventListener('change', (e) => {
  if (e.target.name !== 'mode') return;
  const auto = e.target.value === 'auto';
  modalBody.querySelector('#mode-auto').hidden = !auto;
  modalBody.querySelector('#mode-manual').hidden = auto;
});

modalBody.addEventListener('submit', (e) => {
  e.preventDefault();
  const form = e.target;
  const data = new FormData(form);
  const name = String(data.get('name') ?? '');
  let body;
  if (data.get('mode') === 'auto') {
    const platforms = connectors
      .filter((c) => data.get(`auto:${c.id}`))
      .map((c) => ({ platform: c.id, owner: String(data.get(`owner:${c.id}`) ?? '').trim() }));
    body = { name, create: { private: Boolean(data.get('private')), platforms } };
  } else {
    const targets = connectors
      .map((c) => ({ platform: c.id, remote: String(data.get(`remote:${c.id}`) ?? '').trim() }))
      .filter((t) => t.remote);
    body = { name, targets };
  }
  busy(form.querySelector('[type=submit]'), async () => {
    const r = await api('POST', '/api/mirrors', body);
    const m = r.mirror ?? r;
    modal.close();
    const failed = (r.webhooks ?? []).filter((w) => w.result !== 'ok');
    const note = r.notes?.[0] ?? (failed.length ? `No se pudo configurar el webhook en ${failed.map((w) => w.label).join(', ')}.` : '');
    toast(note ? `Espejo ${m.name} creado. ${note}` : `Espejo ${m.name} creado`, Boolean(note));
    await openMirror(m.name);
  });
});

/* ---------- Gestión de un espejo ---------- */

function summary(r) {
  const failed = [...(r.webhooks ?? []), ...(r.branches ?? []).flatMap((x) => x.outcomes ?? [])].filter((o) => o.result !== 'ok');
  return [...(r.notes ?? []), ...failed.map((o) => `${o.label}: ${o.detail}`)].join(' · ');
}

async function openEditMirror() {
  const [m] = openMirrorData;
  connectors = await api('GET', '/api/connectors');
  const fields = connectors
    .map((c) => {
      const t = m.targets.find((x) => x.platform === c.id);
      return `<label>${esc(c.label)}
        <input name="remote:${esc(c.id)}" value="${esc(t?.remote ?? '')}" placeholder="${esc(c.urlExample)}" autocomplete="off">
      </label>`;
    })
    .join('');
  modalBody.innerHTML = `
    <h2>Plataformas de ${esc(m.name)}</h2>
    <p class="muted">Deja vacía una plataforma para quitarla. Al guardar, Minigit reenvía todas las ramas a las plataformas que queden.</p>
    <form id="edit-mirror">
      ${fields}
      <div class="modal-actions">
        <button type="button" data-action="close">Cancelar</button>
        <button type="submit" class="primary">Guardar</button>
      </div>
    </form>`;
  modal.showModal();
}

function openRenameMirror() {
  const [m] = openMirrorData;
  modalBody.innerHTML = `
    <h2>Renombrar ${esc(m.name)}</h2>
    <p class="muted">Cambia la dirección para hacer push a Minigit: habrá que actualizar el remoto en tus clones.</p>
    <form id="rename-mirror">
      <label>Nombre nuevo <input name="name" required maxlength="64" value="${esc(m.name)}" autocomplete="off"></label>
      <div class="modal-actions">
        <button type="button" data-action="close">Cancelar</button>
        <button type="submit" class="primary">Renombrar</button>
      </div>
    </form>`;
  modal.showModal();
}

// Resolver una divergencia: qué versión conservar y, de cada opción, qué commits se perderían y dónde.
function openResolve(p) {
  const heads = p.heads
    .map((h) => `<li>${esc(h.label)}: ${h.commit ? `<code class="sha">${short(h.commit)}</code>` : '<span class="muted">sin la rama</span>'}</li>`)
    .join('');
  const options = p.options
    .map((o, i) => {
      const losses = o.losses.length
        ? o.losses
            .map(
              (l) => `
          <p class="note">Se pierden ${l.total} commit${l.total === 1 ? '' : 's'} en ${esc(l.label)}:</p>
          <ul class="history">${l.commits
            .map((c) => `<li><code class="sha">${short(c.sha)}</code> ${esc(c.subject)} <span class="muted">${esc(c.author)}</span></li>`)
            .join('')}${l.total > l.commits.length ? `<li class="muted">y ${l.total - l.commits.length} más</li>` : ''}</ul>`,
            )
            .join('')
        : '<p class="muted">No se pierde ningún commit.</p>';
      return `
        <label class="option"><input type="radio" name="keep" value="${esc(o.keep)}" ${i === 0 ? 'checked' : ''}>
          ${esc(o.label)} (<code class="sha">${short(o.commit)}</code>)</label>
        <div class="option-detail">${losses}</div>`;
    })
    .join('');
  modalBody.innerHTML = `
    <h2>Resolver la divergencia de ${esc(p.branch)}</h2>
    <p class="muted">La versión elegida pasa a estar en Minigit y en todas las plataformas. Si alguien cambia la rama mientras tanto, no se toca nada.</p>
    <ul>${heads}</ul>
    <form id="resolve-divergence" data-branch="${esc(p.branch)}" data-confirm="${esc(p.confirm)}">
      ${options}
      <label><input type="checkbox" name="sure" required> Entiendo que los commits indicados se pierden</label>
      <div class="modal-actions">
        <button type="button" data-action="close">Cancelar</button>
        <button type="submit" class="danger">Resolver</button>
      </div>
    </form>`;
  modal.showModal();
}

// Borrar una rama o etiqueta en todas partes: dónde está y confirmación.
function openDeleteRef(p) {
  const what = p.kind === 'branch' ? 'la rama' : 'la etiqueta';
  const places = p.places
    .map((x) => `<li>${esc(x.label)}: ${x.commit ? `<code class="sha">${short(x.commit)}</code>` : '<span class="muted">no está</span>'}</li>`)
    .join('');
  const distinct = new Set(p.places.filter((x) => x.commit).map((x) => x.commit)).size > 1;
  modalBody.innerHTML = `
    <h2>Borrar ${what} ${esc(p.name)}</h2>
    <p class="muted">Se borra en Minigit y en todas las plataformas. Si alguien la cambia mientras tanto, no se borra en ese sitio.</p>
    <ul>${places}</ul>
    ${distinct ? '<p class="note">No está en el mismo commit en todas partes: se pierde lo que tenga cada sitio.</p>' : ''}
    <form id="delete-ref" data-kind="${esc(p.kind)}" data-name="${esc(p.name)}" data-confirm="${esc(p.confirm)}">
      <label>Escribe <code>${esc(p.name)}</code> para confirmar <input name="typed" required autocomplete="off"></label>
      <div class="modal-actions">
        <button type="button" data-action="close">Cancelar</button>
        <button type="submit" class="danger">Borrar</button>
      </div>
    </form>`;
  modal.showModal();
}

function openDeleteTag() {
  modalBody.innerHTML = `
    <h2>Borrar una etiqueta</h2>
    <form id="find-tag">
      <label>Etiqueta <input name="name" required autocomplete="off" placeholder="v1.0.0"></label>
      <div class="modal-actions">
        <button type="button" data-action="close">Cancelar</button>
        <button type="submit" class="primary">Ver dónde está</button>
      </div>
    </form>`;
  modal.showModal();
}

function openDeleteMirror() {
  const [m] = openMirrorData;
  modalBody.innerHTML = `
    <h2>Borrar ${esc(m.name)}</h2>
    <p class="muted">Se borran de Minigit su repositorio, su estado y sus secretos, y se quitan los webhooks de las plataformas. Los repositorios de las plataformas no se tocan.</p>
    <form id="delete-mirror">
      <label>Escribe <code>${esc(m.name)}</code> para confirmar <input name="confirm" required autocomplete="off"></label>
      <div class="modal-actions">
        <button type="button" data-action="close">Cancelar</button>
        <button type="submit" class="danger">Borrar espejo</button>
      </div>
    </form>`;
  modal.showModal();
}

modalBody.addEventListener('submit', (e) => {
  const form = e.target;
  if (!['edit-mirror', 'rename-mirror', 'delete-mirror', 'resolve-divergence', 'delete-ref', 'find-tag'].includes(form.id)) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  const data = new FormData(form);
  busy(form.querySelector('[type=submit]'), async () => {
    const path = `/api/mirrors/${encodeURIComponent(current)}`;
    if (form.id === 'edit-mirror') {
      const targets = connectors
        .map((c) => ({ platform: c.id, remote: String(data.get(`remote:${c.id}`) ?? '').trim() }))
        .filter((t) => t.remote);
      const r = await api('PUT', path, { targets });
      modal.close();
      const note = summary(r);
      toast(note ? `Plataformas guardadas. ${note}` : 'Plataformas guardadas', Boolean(note));
      return loadMirror();
    }
    if (form.id === 'find-tag') {
      return openDeleteRef(await api('POST', `${path}/delete-preview`, { kind: 'tag', name: String(data.get('name')).trim() }));
    }
    if (form.id === 'delete-ref') {
      if (data.get('typed') !== form.dataset.name) throw new Error('El nombre no coincide.');
      const r = await api('POST', `${path}/delete-ref`, { kind: form.dataset.kind, name: form.dataset.name, confirm: form.dataset.confirm });
      modal.close();
      toast(r.deleted ? `${r.name} borrada en todas partes` : r.note, !r.deleted);
      return loadMirror();
    }
    if (form.id === 'resolve-divergence') {
      const r = await api('POST', `${path}/resolve`, { branch: form.dataset.branch, keep: data.get('keep'), confirm: form.dataset.confirm });
      modal.close();
      const failed = r.outcomes.filter((o) => o.result !== 'ok').map((o) => `${o.label}: ${o.detail}`);
      toast(failed.length === 0 ? 'Divergencia resuelta: todas las plataformas tienen la misma versión' : `No se pudo resolver del todo. ${failed.join(' · ')}`, failed.length > 0);
      return loadMirror();
    }
    if (form.id === 'rename-mirror') {
      const r = await api('POST', `${path}/rename`, { name: data.get('name') });
      modal.close();
      toast(summary(r) || 'Espejo renombrado');
      return openMirror(r.mirror.name);
    }
    const r = await api('DELETE', path, { confirm: data.get('confirm') });
    modal.close();
    toast(summary(r) || `Espejo ${r.deleted} borrado`);
    current = null;
    showView('mirrors');
    return loadMirrors();
  });
}, true);

/* ---------- Eventos ---------- */

$('#mirror-body').addEventListener('submit', (e) => {
  if (e.target.id !== 'migrate') return;
  e.preventDefault();
  const source = new FormData(e.target).get('source');
  busy(e.target.querySelector('[type=submit]'), async () => {
    const r = await api('POST', `/api/mirrors/${encodeURIComponent(current)}/migrate`, { source });
    const synced = r.branches.filter((b) => b.status === 'in_sync').length;
    const tagsOk = r.tags.every((t) => t.result === 'ok');
    const allOk = synced === r.branches.length && tagsOk;
    toast(
      allOk
        ? `Migración completa: ${synced} rama${synced === 1 ? '' : 's'} y sus etiquetas`
        : `Migración con avisos: ${synced} de ${r.branches.length} ramas sincronizadas${tagsOk ? '' : '; algunas etiquetas no se copiaron'}`,
      !allOk,
    );
    await loadMirror();
  });
});

document.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-action]');
  if (!btn) return;
  switch (btn.dataset.action) {
    case 'add':
      return openNewMirror();
    case 'open':
      return openMirror(btn.dataset.name);
    case 'close':
      return modal.close();
    case 'reveal': {
      const code = btn.parentElement.querySelector('code.secret');
      const shown = btn.textContent === 'Ocultar';
      code.textContent = shown ? '••••••••' : code.dataset.secret;
      btn.textContent = shown ? 'Mostrar' : 'Ocultar';
      return;
    }
    case 'edit-mirror':
      return void openEditMirror().catch((err) => toast(err.message, true));
    case 'rename-mirror':
      return openRenameMirror();
    case 'delete-mirror':
      return openDeleteMirror();
    case 'delete-tag':
      return openDeleteTag();
    case 'delete-branch':
      return busy(btn, async () =>
        openDeleteRef(await api('POST', `/api/mirrors/${encodeURIComponent(current)}/delete-preview`, { kind: 'branch', name: btn.dataset.branch })),
      );
    case 'configure-webhooks':
      return busy(btn, async () => {
        const r = await api('POST', `/api/mirrors/${encodeURIComponent(current)}/webhooks`);
        const failed = r.filter((o) => o.result !== 'ok');
        toast(
          failed.length === 0 ? 'Webhooks configurados en todas las plataformas' : `${failed.map((o) => `${o.label}: ${o.detail}`).join(' · ')}`,
          failed.length > 0,
        );
      });
    case 'sync':
      return busy(btn, async () => {
        const r = await api('POST', `/api/mirrors/${encodeURIComponent(current)}/sync`);
        const bad = r.branches.filter((b) => b.status !== 'in_sync').length + r.errors.length;
        toast(
          bad === 0 ? `${r.branches.length} rama(s) replicada(s)` : `${bad} rama(s) siguen sin poder replicarse`,
          bad > 0,
        );
        await loadMirror();
      });
    case 'tags':
      return busy(btn, async () => {
        const r = await api('POST', `/api/mirrors/${encodeURIComponent(current)}/tags`);
        const failed = r.outcomes.filter((o) => o.result !== 'ok');
        toast(
          failed.length === 0
            ? 'Etiquetas enviadas a todas las plataformas'
            : `No se pudieron enviar a ${failed.map((o) => o.label).join(', ')}: ${failed[0].detail}`,
          failed.length > 0,
        );
      });
    case 'resolve':
      return busy(btn, async () => openResolve(await api('POST', `/api/mirrors/${encodeURIComponent(current)}/resolution`, { branch: btn.dataset.branch })));
    case 'retry':
      return busy(btn, async () => {
        const r = await api('POST', `/api/mirrors/${encodeURIComponent(current)}/retry`, { branch: btn.dataset.branch });
        toast(r.status === 'in_sync' ? 'Sincronizado en todas las plataformas' : 'Sigue sin poder replicarse', r.status !== 'in_sync');
        await loadMirror();
      });
  }
});

$('#add-mirror').addEventListener('click', openNewMirror);

$('#back').addEventListener('click', () => {
  current = null;
  showView('mirrors');
  loadMirrors();
});

document.querySelector('.tab[data-tab="mirrors"]').addEventListener('click', () => $('#back').click());

$('#refresh').addEventListener('click', () => (current ? loadMirror() : loadMirrors()));

$('#test-notify').addEventListener('click', (e) =>
  busy(e.target, async () => {
    const r = await api('POST', '/api/notifications/test');
    toast(r.results.join(' '));
  }),
);

start();
