// Cuentas: cada plataforma conectada, sus repositorios y convertir uno en espejo.
import { $, ago, anyFailed, api, emptyState, esc, failures, openModal, plural, toast } from '../core.js';
import { go } from '../router.js';
import { batchCard, loadBatch, startBatch } from './adopt-batch.js';
import { accountOf, editAccount, loadSetup, removeAccount, resetAccounts, setupIntro } from './account-setup.js';

export async function accountsPage(_params, view) {
  const [accounts, setup] = await Promise.all([api('GET', '/api/accounts'), loadSetup()]);
  const reload = () => accountsPage(_params, view);
  view.innerHTML = `
    <div class="intro">
      <div><h2>Cuentas</h2>${setup ? setupIntro(setup) : '<p>Las plataformas con las que trabaja Minigit. Las credenciales se configuran en el servidor (variables de entorno).</p>'}</div>
      ${setup ? '<button class="primary" data-act="add-account">Añadir cuenta</button>' : ''}
    </div>
    <div class="cards">${accounts.map((a) => accountCard(a, setup ? accountOf(setup, a.platform) : null)).join('')}</div>`;
  view.onclick = (e) => {
    const btn = e.target.closest('[data-act]');
    if (!btn || !setup) return;
    const existing = btn.dataset.connector ? accountOf(setup, btn.dataset.connector) : null;
    if (btn.dataset.act === 'add-account') return editAccount(setup, null, reload);
    if (btn.dataset.act === 'reset-accounts') return void resetAccounts(reload).catch((err) => toast(err.message, true));
    if (btn.dataset.act === 'edit-account' && existing) return editAccount(setup, existing, reload);
    if (btn.dataset.act === 'remove-account' && existing) return void removeAccount(existing, reload).catch((err) => toast(err.message, true));
  };
}

function accountCard(a, saved = null) {
  const state = a.error
    ? `<span class="badge err">El token falla</span>`
    : a.account
      ? `<span class="badge ok">Conectada</span>`
      : a.configured
        ? `<span class="badge warn">Solo git</span>`
        : `<span class="badge neutral">Sin credenciales</span>`;
  const who = a.account ? `<div class="label">${esc(a.account.name)}</div><div class="path">@${esc(a.account.login)}</div>` : '';
  const note = a.error
    ? `<p class="note">${esc(a.error)}</p>`
    : !a.configured
      ? '<p class="muted">Sin token: Minigit solo puede usar repositorios públicos de esta plataforma.</p>'
      : !a.automate
        ? '<p class="muted">Este conector no usa la API de su plataforma: no puede listar ni crear repositorios.</p>'
        : '';
  return `
    <div class="card account">
      <div class="card-head"><div class="grow"><h3>${esc(a.label)} ${state}</h3><div class="muted small">${esc(a.platform)}</div></div></div>
      ${who ? `<div class="acc-row"><div class="grow">${who}</div></div>` : ''}
      ${note}
      <div class="acc-foot">
        ${a.automate && !a.error ? `<a class="button" href="#/cuentas/${encodeURIComponent(a.platform)}">Ver repositorios</a>` : ''}
        ${saved ? `<button data-act="edit-account" data-connector="${esc(a.platform)}">${saved.unsaved ? 'Configurar' : 'Credenciales'}</button>` : ''}
        ${saved && !saved.unsaved ? `<button class="danger subtle" data-act="remove-account" data-connector="${esc(a.platform)}">Quitar</button>` : ''}
      </div>
    </div>`;
}

const state = { query: '', hideMirrored: false };

export async function accountRepositoriesPage({ platform }, view) {
  const [accounts, repos, batch] = await Promise.all([
    api('GET', '/api/accounts'),
    api('GET', `/api/accounts/${encodeURIComponent(platform)}/repositories`),
    loadBatch(),
  ]);
  const account = accounts.find((a) => a.platform === platform);
  const reload = () => accountRepositoriesPage({ platform }, view);
  // Marcados para convertir (por dirección: sobrevive a buscar y filtrar).
  const picked = new Set();
  const convertible = repos.filter((r) => !r.mirror);
  view.innerHTML = `
    <nav class="crumbs" aria-label="Ruta"><a href="#/cuentas">Cuentas</a> <span aria-hidden="true">/</span> <span>${esc(account?.label ?? platform)}</span></nav>
    <div class="intro">
      <div><h2>Repositorios de ${esc(account?.account ? `@${account.account.login}` : (account?.label ?? platform))}</h2>
      <p>${plural(repos.length, 'repositorio')} en ${esc(account?.label ?? platform)}${convertible.length < repos.length ? `, ${repos.length - convertible.length} ya son espejos` : ''}. Marca los que quieras (o todos) y conviértelos en espejos: Minigit crea los repositorios en las demás plataformas y copia todo.</p></div>
    </div>
    <div id="batch-slot">${batch && batch.platform === platform ? batchCard(batch) : ''}</div>
    ${
      repos.length === 0
        ? emptyState('Esta cuenta no tiene repositorios.')
        : `<div class="toolbar">
            <input id="repo-search" type="search" placeholder="Buscar repositorio… (/)" aria-label="Buscar repositorio" value="${esc(state.query)}">
            <label class="choice"><input type="checkbox" id="hide-mirrored" ${state.hideMirrored ? 'checked' : ''}> Ocultar los que ya son espejos</label>
            ${convertible.length ? `<label class="choice"><input type="checkbox" id="pick-all"> Marcar todos los que no son espejo (${convertible.length})</label>` : ''}
            ${convertible.length ? '<button class="primary" id="convert-picked" disabled>Convertir marcados</button>' : ''}
          </div>
          <div class="card flush"><ul class="commit-list" id="repo-list"></ul></div>`
    }`;
  const list = $('#repo-list', view);
  const button = $('#convert-picked', view);
  const sync = () => {
    if (button) {
      button.disabled = picked.size === 0;
      button.textContent = picked.size ? `Convertir ${plural(picked.size, 'marcado', 'marcados')}` : 'Convertir marcados';
    }
    const all = $('#pick-all', view);
    if (all) {
      all.checked = picked.size > 0 && picked.size === convertible.length;
      all.indeterminate = picked.size > 0 && picked.size < convertible.length;
    }
  };
  const paint = () => {
    if (!list) return;
    const q = state.query.trim().toLowerCase();
    const shown = repos.filter((r) => (!q || r.fullName.toLowerCase().includes(q) || r.description.toLowerCase().includes(q)) && !(state.hideMirrored && r.mirror));
    list.innerHTML = shown.length ? shown.map((r) => repoRow(r, repos.indexOf(r), picked.has(r.remote))).join('') : '<li class="muted pad">Ningún repositorio coincide.</li>';
    sync();
  };
  paint();

  // Mientras la conversión está en marcha, su tarjeta se actualiza sola; al terminar se recarga la lista.
  const poll = async () => {
    if (!view.isConnected || !$('#batch-slot', view)) return;
    const b = await loadBatch().catch(() => null);
    if (!view.isConnected || !b || b.platform !== platform) return;
    $('#batch-slot', view).innerHTML = batchCard(b);
    if (b.status === 'running') setTimeout(() => void poll(), 2000);
    else void reload();
  };
  if (batch?.platform === platform && batch.status === 'running') setTimeout(() => void poll(), 2000);

  view.oninput = (e) => {
    if (e.target.id === 'repo-search') state.query = e.target.value;
    if (e.target.id === 'hide-mirrored') state.hideMirrored = e.target.checked;
    if (e.target.id === 'pick-all') {
      picked.clear();
      if (e.target.checked) for (const r of convertible) picked.add(r.remote);
    }
    if (e.target.matches('[data-pick]')) {
      const r = repos[Number(e.target.dataset.pick)];
      if (e.target.checked) picked.add(r.remote);
      else picked.delete(r.remote);
      return sync();
    }
    paint();
  };
  view.onclick = (e) => {
    const btn = e.target.closest('[data-adopt]');
    if (btn) return void adopt(platform, account, repos[Number(btn.dataset.adopt)]);
    if (e.target.closest('#convert-picked')) {
      const chosen = repos.filter((r) => picked.has(r.remote));
      return void startBatch(platform, account, chosen, suggestName, reload).catch((err) => toast(err.message, true));
    }
    if (e.target.closest('[data-act="batch-cancel"]')) {
      if (!confirm('¿Cancelar la conversión? El repositorio que está en curso termina; los demás no se hacen.')) return;
      void api('POST', '/api/adopt-batch/cancel').then(() => toast('Se para al terminar el que está en curso'), (err) => toast(err.message, true));
    }
  };
}

function repoRow(r, i, checked) {
  return `
    <li>
      ${r.mirror ? '<span class="pick-gap"></span>' : `<input type="checkbox" class="pick" data-pick="${i}" ${checked ? 'checked' : ''} aria-label="Marcar ${esc(r.fullName)}">`}
      <div class="grow">
        <strong>${esc(r.fullName)}</strong>
        ${r.private ? '<span class="badge neutral">Privado</span>' : '<span class="badge neutral">Público</span>'}
        ${r.archived ? '<span class="badge warn">Archivado</span>' : ''}
        <div class="muted small">${r.description ? `${esc(r.description)} · ` : ''}${r.updatedAt ? `actualizado ${ago(r.updatedAt)}` : ''}</div>
      </div>
      ${r.webUrl ? `<a class="button small" href="${esc(r.webUrl)}" target="_blank" rel="noopener noreferrer">Abrir</a>` : ''}
      ${r.mirror ? `<a class="button small" href="#/espejos/${encodeURIComponent(r.mirror)}">Espejo ${esc(r.mirror)}</a>` : `<button class="small" data-adopt="${i}">Convertir solo este</button>`}
    </li>`;
}

// Nombre de espejo a partir del nombre del repositorio (minúsculas y solo los caracteres válidos).
const suggestName = (name) => name.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[._-]+/, '').slice(0, 64) || 'espejo';

async function adopt(platform, account, repo) {
  const accounts = await api('GET', '/api/accounts');
  const others = accounts.filter((a) => a.platform !== platform);
  openModal(
    `<h2>Convertir ${esc(repo.fullName)} en espejo</h2>
    <p class="muted">Minigit creará (o reutilizará, si ya existen) los repositorios en las plataformas que elijas, y copiará en ellos todas las ramas y etiquetas de ${esc(account?.label ?? platform)}. El original no se toca.</p>
    <form>
      <label>Nombre del espejo <small>Letras minúsculas, números, punto, guion o guion bajo.</small>
        <input name="name" required maxlength="64" value="${esc(suggestName(repo.name))}" autocomplete="off"></label>
      <fieldset class="choices"><legend>Replicar también en</legend>
        ${
          others.length
            ? others
                .map(
                  (a) => `
          <div class="auto-platform">
            <label class="choice"><input type="checkbox" name="to:${esc(a.platform)}" ${a.automate && !a.error ? 'checked' : 'disabled'}> ${esc(a.label)}
              ${a.automate && !a.error ? '' : '<span class="badge neutral">no disponible</span>'}</label>
            <input name="owner:${esc(a.platform)}" placeholder="Cuenta u organización (vacío: la del token)" autocomplete="off" ${a.automate && !a.error ? '' : 'disabled'} aria-label="Cuenta en ${esc(a.label)}">
          </div>`,
                )
                .join('')
            : '<p class="muted">No hay más plataformas configuradas.</p>'
        }
      </fieldset>
      <label class="choice"><input type="checkbox" name="private" ${repo.private ? 'checked' : ''}> Repositorios nuevos privados</label>
      <label>Descripción <input name="description" maxlength="300" value="${esc(repo.description)}" autocomplete="off"></label>
      <div class="modal-actions">
        <button type="button" data-action="close">Cancelar</button>
        <button type="submit" class="primary">Convertir en espejo</button>
      </div>
    </form>`,
    {
      onSubmit: async (data) => {
        const targets = others.filter((a) => data.get(`to:${a.platform}`)).map((a) => ({ platform: a.platform, owner: String(data.get(`owner:${a.platform}`) ?? '').trim() }));
        if (targets.length === 0) throw new Error('Elige al menos otra plataforma.');
        const r = await api('POST', `/api/accounts/${encodeURIComponent(platform)}/adopt`, {
          remote: repo.remote,
          name: String(data.get('name') ?? ''),
          private: Boolean(data.get('private')),
          description: String(data.get('description') ?? ''),
          targets,
        });
        const synced = r.migration.branches.filter((b) => b.status === 'in_sync').length;
        const note = failures(r);
        toast(`Espejo ${r.mirror.name} creado: ${plural(synced, 'rama copiada', 'ramas copiadas')}.${note ? ` ${note}` : ''}`, anyFailed(r));
        go(`/espejos/${encodeURIComponent(r.mirror.name)}`);
      },
    },
  );
}
