// Lista de espejos, con búsqueda y filtro por estado, y el alta de un espejo nuevo.
import { $, anyFailed, api, badge, emptyState, esc, failures, openModal, overallStatus, plural, toast } from '../core.js';
import { go } from '../router.js';

const FILTERS = [
  ['all', 'Todos'],
  ['diverged', 'Divergencias'],
  ['pending', 'Pendientes'],
  ['in_sync', 'Sincronizados'],
];

// Lo que se buscó y filtró se conserva al volver a la lista.
const state = { query: '', filter: 'all' };

export async function mirrorsPage(_params, view) {
  const mirrors = await api('GET', '/api/mirrors');
  view.innerHTML = `
    <div class="intro">
      <div>
        <h2>Espejos</h2>
        <p>Cada espejo recibe tus push y los replica a la vez en todas sus plataformas.</p>
      </div>
      <button class="primary" data-action="new-mirror" title="Nuevo espejo (n)">+ Nuevo espejo</button>
    </div>
    ${
      mirrors.length === 0
        ? emptyState('Todavía no tienes espejos. Crea uno para empezar a replicar tus push.', '<button class="primary" data-action="new-mirror">+ Nuevo espejo</button>')
        : `<div class="toolbar">
            <input id="mirror-search" type="search" placeholder="Buscar espejo o repositorio… (/)" aria-label="Buscar espejo" value="${esc(state.query)}">
            <div class="chips" role="group" aria-label="Filtrar por estado">
              ${FILTERS.map(([k, l]) => `<button class="chip${state.filter === k ? ' active' : ''}" data-filter="${k}" aria-pressed="${state.filter === k}">${l} <span class="count">${count(mirrors, k)}</span></button>`).join('')}
            </div>
          </div>
          <div id="mirror-list" class="cards"></div>`
    }`;

  const list = $('#mirror-list', view);
  const paint = () => {
    if (!list) return;
    const q = state.query.trim().toLowerCase();
    const shown = mirrors.filter(
      (m) =>
        (state.filter === 'all' || overallStatus(m) === state.filter) &&
        (!q || m.name.includes(q) || m.targets.some((t) => t.remote.toLowerCase().includes(q) || t.label.toLowerCase().includes(q))),
    );
    list.innerHTML = shown.length ? shown.map(mirrorCard).join('') : '<p class="muted">Ningún espejo coincide.</p>';
  };
  paint();

  view.oninput = (e) => {
    if (e.target.id !== 'mirror-search') return;
    state.query = e.target.value;
    paint();
  };
  view.onclick = (e) => {
    const chip = e.target.closest('[data-filter]');
    if (chip) {
      state.filter = chip.dataset.filter;
      for (const c of view.querySelectorAll('[data-filter]')) {
        c.classList.toggle('active', c === chip);
        c.setAttribute('aria-pressed', String(c === chip));
      }
      return paint();
    }
    if (e.target.closest('[data-action="new-mirror"]')) return void newMirror();
  };
}

function count(mirrors, filter) {
  return filter === 'all' ? mirrors.length : mirrors.filter((m) => overallStatus(m) === filter).length;
}

function mirrorCard(m) {
  const outdated = m.branches.filter((b) => b.outdated).length;
  return `
    <a class="card account link-card" href="#/espejos/${encodeURIComponent(m.name)}">
      <div class="card-head">
        <div class="grow">
          <h3>${esc(m.name)} ${badge(overallStatus(m))}</h3>
          <div class="muted">${m.branches.length === 0 ? 'Aún no ha sincronizado ninguna rama' : plural(m.branches.length, 'rama')}${outdated ? ` · ${plural(outdated, 'rama')} sin replicar` : ''}</div>
        </div>
      </div>
      ${m.targets.map((t) => `<div class="acc-row"><div class="grow"><div class="label">${esc(t.label)}</div><div class="path">${esc(t.remote)}</div></div></div>`).join('')}
    </a>`;
}

// Alta de un espejo: Minigit crea los repositorios por la API de cada plataforma, o se dan los que ya existen.
export async function newMirror() {
  const connectors = await api('GET', '/api/connectors').catch((err) => toast(err.message, true));
  if (!connectors) return;
  const missing = (c) => (c.configured ? '' : '<span class="badge neutral">sin credenciales</span>');
  openModal(
    `
    <h2>Nuevo espejo</h2>
    <p class="muted">Minigit creará un repositorio propio al que harás push, y lo replicará en al menos dos plataformas.</p>
    <form>
      <label>Nombre
        <small>Letras, números, punto, guion o guion bajo.</small>
        <input name="name" required maxlength="64" placeholder="mi-proyecto" autocomplete="off">
      </label>
      <fieldset class="choices">
        <legend>Repositorios</legend>
        <label class="choice"><input type="radio" name="mode" value="auto" checked> Crearlos por mí</label>
        <label class="choice"><input type="radio" name="mode" value="manual"> Usar repositorios que ya existen</label>
      </fieldset>
      <div data-mode="auto">
        ${connectors
          .map(
            (c) => `
          <div class="auto-platform">
            <label class="choice"><input type="checkbox" name="auto:${esc(c.id)}" ${c.configured ? 'checked' : 'disabled'}> ${esc(c.label)} ${missing(c)}</label>
            <input name="owner:${esc(c.id)}" placeholder="Cuenta u organización (vacío: la del token)" autocomplete="off" ${c.configured ? '' : 'disabled'} aria-label="Cuenta en ${esc(c.label)}">
          </div>`,
          )
          .join('')}
        <label class="choice"><input type="checkbox" name="private" checked> Repositorios privados</label>
        <label>Descripción (opcional) <input name="description" maxlength="350" autocomplete="off"></label>
      </div>
      <div data-mode="manual" hidden>
        ${connectors.map((c) => `<label>${esc(c.label)} ${missing(c)}<input name="remote:${esc(c.id)}" placeholder="${esc(c.urlExample)}" autocomplete="off"></label>`).join('')}
      </div>
      <div class="modal-actions">
        <button type="button" data-action="close">Cancelar</button>
        <button type="submit" class="primary">Crear espejo</button>
      </div>
    </form>`,
    {
      onInput: (e, form) => {
        if (e.target.name !== 'mode') return;
        for (const box of form.querySelectorAll('[data-mode]')) box.hidden = box.dataset.mode !== e.target.value;
      },
      onSubmit: async (data) => {
        const name = String(data.get('name') ?? '');
        let body;
        if (data.get('mode') === 'auto') {
          const platforms = connectors
            .filter((c) => data.get(`auto:${c.id}`))
            .map((c) => ({ platform: c.id, owner: String(data.get(`owner:${c.id}`) ?? '').trim() }));
          body = { name, create: { private: Boolean(data.get('private')), description: String(data.get('description') ?? ''), platforms } };
        } else {
          const targets = connectors
            .map((c) => ({ platform: c.id, remote: String(data.get(`remote:${c.id}`) ?? '').trim() }))
            .filter((t) => t.remote);
          body = { name, targets };
        }
        const r = await api('POST', '/api/mirrors', body);
        const m = r.mirror ?? r;
        const note = failures(r);
        toast(note ? `Espejo ${m.name} creado. ${note}` : `Espejo ${m.name} creado`, anyFailed(r));
        go(`/espejos/${encodeURIComponent(m.name)}`);
      },
    },
  );
}

