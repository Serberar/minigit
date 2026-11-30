// Actividad: todo lo que ha pasado, del más reciente al más antiguo, con filtros por espejo y por tipo.
import { ago, api, esc, when } from '../core.js';

const KINDS = [
  ['', 'Todo'],
  ['replication', 'Réplicas'],
  ['mirror', 'Espejos'],
  ['sync', 'Resoluciones y migraciones'],
  ['ref', 'Borrados'],
  ['people', 'Personas'],
  ['issue', 'Issues'],
  ['incident', 'Incidencias'],
];
const RESULT = { ok: ['✓', 'ok', 'Hecho'], warn: ['!', 'warn', 'A medias'], error: ['✕', 'err', 'Falló'] };

export async function activityPage({ query }, view) {
  const mirror = query.get('espejo') ?? '';
  const kind = query.get('tipo') ?? '';
  const link = (m, k) => {
    const p = new URLSearchParams();
    if (m) p.set('espejo', m);
    if (k) p.set('tipo', k);
    const s = p.toString();
    return `#/actividad${s ? `?${s}` : ''}`;
  };
  const [mirrors, first] = await Promise.all([api('GET', '/api/mirrors'), load(mirror, kind)]);
  view.innerHTML = `
    <div class="intro"><div><h2>Actividad</h2><p>Lo que ha pasado en Minigit: réplicas, cambios en los espejos, borrados, personas, issues e incidencias.</p></div></div>
    <div class="toolbar">
      <label class="ref-picker"><span class="muted small">Espejo</span>
        <select id="activity-mirror">
          <option value="">Todos</option>
          ${mirrors.map((m) => `<option value="${esc(m.name)}" ${m.name === mirror ? 'selected' : ''}>${esc(m.name)}</option>`).join('')}
        </select>
      </label>
      <div class="chips" role="group" aria-label="Tipo">
        ${KINDS.map(([k, l]) => `<a class="chip${k === kind ? ' active' : ''}" href="${link(mirror, k)}">${l}</a>`).join('')}
      </div>
    </div>
    <div class="card flush"><ul class="activity-list" id="activity-list"></ul></div>
    <div class="actions spaced-top"><button id="more-activity" hidden>Ver más</button></div>`;

  const list = view.querySelector('#activity-list');
  const more = view.querySelector('#more-activity');
  let next = null;
  const add = (page) => {
    list.insertAdjacentHTML('beforeend', page.items.map(item).join(''));
    if (!list.children.length) list.innerHTML = '<li class="muted pad">No hay actividad con estos filtros.</li>';
    next = page.next;
    more.hidden = !page.more;
  };
  add(first);
  more.onclick = async () => {
    more.disabled = true;
    try {
      add(await load(mirror, kind, next));
    } finally {
      more.disabled = false;
    }
  };
  view.querySelector('#activity-mirror').onchange = (e) => (location.hash = link(e.target.value, kind));
}

function load(mirror, kind, before) {
  const p = new URLSearchParams({ limit: '50' });
  if (mirror) p.set('mirror', mirror);
  if (kind) p.set('kind', kind);
  if (before) p.set('before', before);
  return api('GET', `/api/activity?${p}`);
}

function item(i) {
  const [icon, cls, label] = RESULT[i.result] ?? RESULT.ok;
  const where = i.mirror ? `<a href="#/espejos/${encodeURIComponent(i.mirror)}">${esc(i.mirror)}</a>` : '';
  return `
    <li>
      <span class="activity-icon ${cls}" title="${label}" aria-label="${label}">${icon}</span>
      <div class="grow">
        <div>${esc(i.summary)}</div>
        <div class="muted small">${ago(i.at)}${where ? ` · ${where}` : ''}</div>
        ${i.details.length ? `<details class="more"><summary>Detalles</summary><ul class="history">${i.details.map((d) => `<li>${esc(d)}</li>`).join('')}</ul></details>` : ''}
      </div>
      <time class="muted small nowrap" datetime="${esc(i.at)}">${esc(when(i.at))}</time>
    </li>`;
}
