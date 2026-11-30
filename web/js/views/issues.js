// Issues y pull requests de cada plataforma de un espejo. Cada plataforma tiene las suyas: no se sincronizan.
import { ago, api, busy, esc, mirrorPath, openModal, plural, toast } from '../core.js';

const base = (m, tab) => `#/espejos/${encodeURIComponent(m.name)}/${tab}`;
const stateChips = (m, tab, state) => `
  <div class="chips" role="group" aria-label="Estado">
    <a class="chip${state === 'open' ? ' active' : ''}" href="${base(m, tab)}">Abiertas</a>
    <a class="chip${state === 'closed' ? ' active' : ''}" href="${base(m, tab)}?estado=cerradas">Cerradas</a>
  </div>`;
const titleLink = (x) => (x.webUrl ? `<a class="commit-subject" href="${esc(x.webUrl)}" target="_blank" rel="noopener noreferrer">${esc(x.title)}</a>` : `<span class="commit-subject">${esc(x.title)}</span>`);

function section(p, rows, empty) {
  return `
    <div class="card flush issue-platform">
      <div class="file-head"><strong>${esc(p.label)}</strong>${p.error ? '' : `<span class="muted small">${p.items.length}</span>`}</div>
      ${p.error ? `<p class="muted pad">${esc(p.error)}</p>` : p.items.length ? `<ul class="commit-list">${p.items.map(rows).join('')}</ul>` : `<p class="muted pad">${empty}</p>`}
    </div>`;
}

export async function issuesTab(m, body, reload, { query }) {
  const state = query.get('estado') === 'cerradas' ? 'closed' : 'open';
  const list = await api('GET', `${mirrorPath(m.name)}/issues?state=${state}`);
  const usable = list.platforms.filter((p) => !p.error);
  body.innerHTML = `
    <div class="toolbar">
      ${stateChips(m, 'issues', state)}
      <span class="grow"></span>
      ${usable.length ? '<button class="primary" data-new-issue>+ Nueva issue</button>' : ''}
    </div>
    ${list.platforms
      .map((p) =>
        section(
          p,
          (i) => `
          <li>
            <div class="grow">
              <span class="muted">#${i.number}</span> ${titleLink(i)}
              ${i.labels.map((l) => `<span class="badge neutral">${esc(l)}</span>`).join(' ')}
              <div class="muted small">${esc(i.author)} · actualizada ${ago(i.updatedAt)}${i.comments ? ` · ${plural(i.comments, 'comentario')}` : ''}</div>
            </div>
            <button class="small" data-issue-state="${state === 'open' ? 'closed' : 'open'}" data-platform="${esc(p.platform)}" data-number="${i.number}">${state === 'open' ? 'Cerrar' : 'Reabrir'}</button>
          </li>`,
          state === 'open' ? 'No hay issues abiertas.' : 'No hay issues cerradas.',
        ),
      )
      .join('')}`;

  body.onclick = (e) => {
    if (e.target.closest('[data-new-issue]')) {
      openModal(
        `<h2>Nueva issue</h2>
        <form>
          <label>Plataforma <select name="platform">${usable.map((p) => `<option value="${esc(p.platform)}">${esc(p.label)}</option>`).join('')}</select></label>
          <label>Título <input name="title" required maxlength="255" autocomplete="off"></label>
          <label>Descripción <small>Admite Markdown.</small><textarea name="body" rows="8" maxlength="65536"></textarea></label>
          <div class="modal-actions">
            <button type="button" data-action="close">Cancelar</button>
            <button type="submit" class="primary">Crear issue</button>
          </div>
        </form>`,
        {
          onSubmit: async (data) => {
            const created = await api('POST', `${mirrorPath(m.name)}/issues`, { platform: data.get('platform'), title: data.get('title'), body: data.get('body') });
            toast(`Issue #${created.number} creada`);
            await reload();
          },
        },
      );
      return;
    }
    const btn = e.target.closest('[data-issue-state]');
    if (!btn) return;
    void busy(btn, async () => {
      await api('POST', `${mirrorPath(m.name)}/issue-state`, { platform: btn.dataset.platform, number: Number(btn.dataset.number), state: btn.dataset.issueState });
      toast(btn.dataset.issueState === 'closed' ? 'Issue cerrada' : 'Issue reabierta');
      await reload();
    });
  };
}

const PR_STATE = { open: ['Abierta', 'ok'], closed: ['Cerrada', 'neutral'], merged: ['Fusionada', 'ok'] };

export async function pullsTab(m, body, _reload, { query }) {
  const state = query.get('estado') === 'cerradas' ? 'closed' : 'open';
  const list = await api('GET', `${mirrorPath(m.name)}/pulls?state=${state}`);
  body.innerHTML = `
    <div class="toolbar">${stateChips(m, 'pull-requests', state)}<span class="grow"></span><span class="muted small">Se crean y se revisan en cada plataforma.</span></div>
    ${list.platforms
      .map((p) =>
        section(
          p,
          (x) => `
          <li>
            <div class="grow">
              <span class="muted">#${x.number}</span> ${titleLink(x)}
              <span class="badge ${PR_STATE[x.state][1]}">${PR_STATE[x.state][0]}</span> ${x.draft ? '<span class="badge neutral">Borrador</span>' : ''}
              <div class="muted small">${esc(x.author)} · <code>${esc(x.source)}</code> → <code>${esc(x.target)}</code> · ${ago(x.createdAt)}</div>
            </div>
          </li>`,
          state === 'open' ? 'No hay pull requests abiertas.' : 'No hay pull requests cerradas.',
        ),
      )
      .join('')}`;
}
