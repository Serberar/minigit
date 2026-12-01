// Panel: cómo está todo de un vistazo, qué necesita atención y qué ha pasado últimamente.
import { ago, api, badge, busy, emptyState, esc, KIND, mirrorPath, outdatedBadge, plural, RESULT, short, toast } from '../core.js';
import { newMirror } from './mirrors.js';

const REFRESH_MS = 30_000;

// Fichas de cifras: la cifra va en el color del texto; el estado lo dicen el icono y la etiqueta, no el color solo.
const TILES = [
  ['mirrors', 'Espejos', '', '▣'],
  ['in_sync', 'Ramas sincronizadas', 'ok', '✓'],
  ['pending', 'Ramas pendientes', 'warn', '⏳'],
  ['diverged', 'Divergencias', 'err', '⚠'],
  ['outdated', 'Ramas sin replicar', 'warn', '↻'],
];

export async function panelPage(_params, view) {
  const paint = async () => {
    const o = await api('GET', '/api/overview');
    view.innerHTML = o.mirrors === 0 ? welcome(o) : dashboard(o);
  };
  await paint();
  view.onclick = (e) => {
    const btn = e.target.closest('[data-action]');
    if (!btn) return;
    if (btn.dataset.action === 'new-mirror') return void newMirror();
    if (btn.dataset.action === 'retry') {
      return void busy(btn, async () => {
        const r = await api('POST', `${mirrorPath(btn.dataset.mirror)}/retry`, { branch: btn.dataset.branch });
        toast(r.status === 'in_sync' ? 'Sincronizado en todas las plataformas' : 'Sigue sin poder replicarse', r.status !== 'in_sync');
        await paint();
      });
    }
    if (btn.dataset.action === 'sync') {
      return void busy(btn, async () => {
        const r = await api('POST', `${mirrorPath(btn.dataset.mirror)}/sync`);
        const bad = r.branches.filter((b) => b.status !== 'in_sync').length + r.errors.length;
        toast(bad === 0 ? 'Replicado' : `${plural(bad, 'rama')} siguen sin poder replicarse`, bad > 0);
        await paint();
      });
    }
  };
  // Se actualiza solo mientras está a la vista (y no con una ventana abierta).
  const timer = setInterval(() => {
    // Si ya no está a la vista (se fue a otra página), no vuelve a pintarse nunca.
    if (!view.isConnected) return clearInterval(timer);
    if (!document.hidden && !document.querySelector('#modal').open) void paint().catch(() => undefined);
  }, REFRESH_MS);
  return () => clearInterval(timer);
}

function welcome(o) {
  return `
    <div class="intro"><div><h2>Bienvenido a Minigit</h2><p>Haz push a un solo sitio y Minigit lo replica en todas tus plataformas.</p></div></div>
    <div class="cards">
      <div class="card">
        <h3>1. Cuentas</h3>
        <p class="muted">${o.connectors.configured} de ${o.connectors.total} plataformas tienen credenciales. Sin ellas, Minigit solo puede usar repositorios públicos.</p>
      </div>
      <div class="card">
        <h3>2. Tu primer espejo</h3>
        <p class="muted">Minigit crea los repositorios en las plataformas, o usa los que ya tienes y copia todo con la primera migración.</p>
        <button class="primary" data-action="new-mirror">+ Nuevo espejo</button>
      </div>
      <div class="card">
        <h3>3. Haz push</h3>
        <p class="muted">Añade Minigit como remoto de tu proyecto. Cada push llega a todas las plataformas a la vez.</p>
      </div>
    </div>`;
}

function dashboard(o) {
  const values = { mirrors: o.mirrors, ...o.branches };
  return `
    <div class="intro">
      <div><h2>Panel</h2><p>${o.attention.length === 0 ? 'Todo está sincronizado.' : `${plural(o.attention.length, 'rama necesita', 'ramas necesitan')} atención.`}</p></div>
      <span class="muted small">Se actualiza solo cada 30 segundos</span>
    </div>
    <div class="tiles" role="list">
      ${TILES.map(
        ([key, label, cls, icon]) => `
        <div class="tile" role="listitem">
          <div class="tile-label">${cls ? `<span class="tile-icon ${cls}" aria-hidden="true">${icon}</span>` : ''}${label}</div>
          <div class="tile-value">${values[key].toLocaleString('es-ES')}</div>
        </div>`,
      ).join('')}
    </div>
    <div class="repo-layout">
      <div class="col">
        <div class="card">
          <h3>Necesita atención</h3>
          ${o.attention.length === 0 ? emptyState('Nada pendiente: todas las ramas están en todas sus plataformas.') : `<ul class="attention">${o.attention.map(attentionItem).join('')}</ul>`}
        </div>
        <div class="card">
          <h3>Últimos movimientos</h3>
          ${o.recent.length === 0 ? '<p class="muted">Aún no hay movimientos.</p>' : `<ul class="history recent">${o.recent.map(recentItem).join('')}</ul>`}
        </div>
      </div>
      <div class="col">
        ${reconcileCard(o.reconcile)}
      </div>
    </div>`;
}

function attentionItem(a) {
  const link = `#/espejos/${encodeURIComponent(a.mirror)}`;
  const where = a.failed.length ? ` en ${esc(a.failed.join(', '))}` : '';
  const action =
    a.status === 'diverged'
      ? `<a class="button" href="${link}">Resolver</a>`
      : a.status === 'pending'
        ? `<button data-action="retry" data-mirror="${esc(a.mirror)}" data-branch="${esc(a.branch)}">Reintentar</button>`
        : `<button data-action="sync" data-mirror="${esc(a.mirror)}">Replicar</button>`;
  return `
    <li>
      <div class="grow">
        <a href="${link}"><strong>${esc(a.mirror)}</strong> / ${esc(a.branch)}</a>
        ${a.status === 'new' ? '' : badge(a.status)} ${a.outdated ? outdatedBadge : ''}
        <div class="muted small">${a.commit ? `<code class="sha">${short(a.commit)}</code>` : ''}${where}${a.since ? ` · ${ago(a.since)}` : ''}</div>
      </div>
      ${action}
    </li>`;
}

function recentItem(e) {
  const results = e.outcomes.map((x) => `${x.label} ${RESULT[x.result]}`).join(' · ');
  return `
    <li>
      <span class="when">${ago(e.at)}</span>
      <a href="#/espejos/${encodeURIComponent(e.mirror)}">${esc(e.mirror)}</a> / ${esc(e.branch)}
      ${badge(e.status)} <span>${KIND[e.kind] ?? esc(e.kind)}</span> <code class="sha">${short(e.commit)}</code>
      <span class="muted">${esc(results)}</span>
    </li>`;
}

function reconcileCard(r) {
  if (!r) {
    return `<div class="card"><h3>Puesta al día</h3><p class="muted">Aún no ha terminado ninguna vuelta desde que arrancó Minigit. Cada minuto reintenta lo pendiente y replica lo que llegó sin replicarse; cada pocos minutos, consulta además las plataformas.</p></div>`;
  }
  return `
    <div class="card">
      <h3>Puesta al día</h3>
      <dl class="facts">
        <dt>Última vuelta</dt><dd>${ago(r.at)}${r.pollPlatforms ? ', consultando las plataformas' : ''}</dd>
        <dt>Reintentos</dt><dd>${r.retried}</dd>
        <dt>Ramas replicadas</dt><dd>${r.synced}</dd>
        <dt>Cambios traídos</dt><dd>${r.pulled}</dd>
      </dl>
      ${r.errors.length ? `<p class="note">Problemas:</p><ul class="history">${r.errors.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}
    </div>`;
}
