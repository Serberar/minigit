// Inicio: el panel de tus proyectos. Una pestaña con los que lleva Minigit, una por cada cuenta conectada (los que
// aún solo están allí) y otra con los compartidos contigo. Se marcan uno o varios y arriba se elige qué hacer:
// pasarlos a Minigit, descargarlos, archivarlos, hacerlos privados o públicos, ocultarlos..., sin entrar nunca en
// la web de cada servicio.
import { $, api, busy, emptyState, esc, openModal, plural, serverInfo, toast } from '../core.js';
import { batchCard, loadBatch, startBatch } from './adopt-batch.js';

// Preferencias de esta ventana (no son datos: se pueden perder sin problema).
const store = {
  get(key, fallback) {
    try {
      const v = localStorage.getItem(`minigit.inicio.${key}`);
      return v === null ? fallback : JSON.parse(v);
    } catch {
      return fallback;
    }
  },
  set(key, value) {
    try {
      localStorage.setItem(`minigit.inicio.${key}`, JSON.stringify(value));
    } catch {
      // Sin almacenamiento, se olvida al cerrar.
    }
  },
};

const state = { query: '', tab: store.get('tab', 'minigit'), archived: false, showHidden: false };

const TARGET = {
  ok: ['ok', '✓', 'al día'],
  empty: ['neutral', '○', 'vacío, a la espera del primer cambio'],
  outdated: ['warn', '↻', 'falta copiar el último cambio'],
  pending: ['warn', '⏳', 'no le llegó el último cambio'],
  diverged: ['err', '⚠', 'tiene cambios distintos'],
};

// Nombre de proyecto a partir del de un repositorio (minúsculas y solo los caracteres válidos).
const suggestName = (name) => name.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[._-]+/, '').slice(0, 64) || 'proyecto';
const quote = (s) => (/\s/.test(s) ? `"${s}"` : s);

export async function homePage({ query }, view) {
  const info = await serverInfo().catch(() => ({ local: false }));
  let data = await api('GET', '/api/projects');
  let batch = await loadBatch().catch(() => null);
  let work = info.local ? await api('GET', '/api/local/work-folder').catch(() => null) : null;
  // Lo que se ocultó antes en esta ventana pasa a guardarse en Minigit (así no se pierde).
  const old = store.get('ocultos', []);
  if (Array.isArray(old) && old.length) {
    await api('POST', '/api/projects/hide', { remotes: old, hidden: true }).catch(() => undefined);
    store.set('ocultos', []);
    data = await api('GET', '/api/projects');
  }
  // El grupo (o la persona) de un repositorio: lo primero de su nombre completo.
  const groupOf = (r) => r.fullName.split('/')[0];
  // Lo marcado: "m:<proyecto>" para los de Minigit y "r:<dirección>" para los repositorios de una cuenta.
  const picked = new Set();
  const keyOf = (x) => (x.targets ? `m:${x.name}` : `r:${x.remote}`);

  const reload = async (refresh = true) => {
    data = await api('GET', `/api/projects${refresh ? '?refresh=1' : ''}`);
    batch = await loadBatch().catch(() => null);
    paint();
  };

  const q = () => state.query.trim().toLowerCase();
  const matches = (text) => !q() || text.toLowerCase().includes(q());
  const loose = (r) => !r.mirror && (state.archived || !r.archived);
  const tabs = () => {
    const list = [{ id: 'minigit', label: 'Minigit', count: data.mirrors.filter((m) => state.archived || !m.archived).length }];
    for (const a of data.accounts) {
      list.push({ id: a.platform, label: a.login ? `${a.label} · ${a.login}` : a.label, count: data.repositories.filter((r) => r.platform === a.platform && r.mine && loose(r) && !r.hidden).length, error: a.error });
    }
    const shared = data.repositories.filter((r) => !r.mine && loose(r));
    if (shared.length) list.push({ id: 'compartidos', label: 'Compartidos contigo', count: shared.filter((r) => !r.hidden).length });
    return list;
  };

  const hiddenCount = () => data.repositories.filter((r) => r.hidden && !r.mirror).length;

  // Lo que se ve en la pestaña de ahora (con la búsqueda y los filtros).
  const visibleItems = () => {
    if (state.tab === 'minigit') return data.mirrors.filter((m) => (state.archived || !m.archived) && (matches(m.name) || matches(m.description)));
    const mineTab = state.tab !== 'compartidos';
    return data.repositories.filter(
      (r) => (mineTab ? r.platform === state.tab && r.mine : !r.mine) && loose(r) && (state.showHidden || !r.hidden) && (matches(r.fullName) || matches(r.description)),
    );
  };
  const pickedItems = () => [...data.mirrors, ...data.repositories].filter((x) => picked.has(keyOf(x)));

  const paint = () => {
    const all = tabs();
    if (!all.some((t) => t.id === state.tab)) state.tab = 'minigit';
    const tab = all.find((t) => t.id === state.tab);
    view.innerHTML = `
      <div class="intro">
        <div><h2>Tus proyectos</h2><p>Marca uno o varios y elige arriba qué hacer con ellos. Los que lleva Minigit se mantienen iguales en todos tus servicios.</p></div>
        <div class="actions">
          <button data-act="refresh" title="Volver a preguntar a tus servicios">Actualizar</button>
          <button class="primary" data-act="new">+ Nuevo proyecto</button>
        </div>
      </div>
      ${data.accounts.length === 0 ? `<div class="note">Todavía no hay ninguna cuenta conectada. <a href="#/cuentas">Conecta tus cuentas</a> para ver aquí tus proyectos.</div>` : ''}
      ${batch && (batch.status === 'running' || store.get('conversionVista', null) !== batch.startedAt) ? batchCard(batch, { dismissible: true }) : ''}
      <div class="tabs" role="tablist">
        ${all.map((t) => `<button role="tab" class="tab${t.id === state.tab ? ' active' : ''}" aria-selected="${t.id === state.tab}" data-tab="${esc(t.id)}">${esc(t.label)} <span class="count">${t.error ? '!' : t.count}</span></button>`).join('')}
      </div>
      <div class="toolbar">
        <input id="home-search" type="search" placeholder="Buscar proyecto… (/)" aria-label="Buscar proyecto" value="${esc(state.query)}">
        <label class="choice"><input type="checkbox" id="show-archived" ${state.archived ? 'checked' : ''}> Ver archivados</label>
        ${hiddenCount() ? `<label class="choice"><input type="checkbox" id="show-hidden" ${state.showHidden ? 'checked' : ''}> Ver ocultos (${hiddenCount()})</label>` : ''}
      </div>
      <div id="tab-body">${body(tab)}</div>`;
    syncPicked();
  };

  // La pestaña: su explicación, la barra de acciones para lo marcado y la lista.
  const body = (tab) => {
    if (tab?.error) return `<div class="result err">No se pudo leer ${esc(tab.label)}: ${esc(tab.error)}. Revisa su token en <a href="#/cuentas">Cuentas</a>.</div>`;
    const items = visibleItems();
    let intro = '';
    let groups = '';
    if (state.tab === 'minigit') {
      if (!data.mirrors.length) return emptyState('Todavía no hay proyectos en Minigit. Pasa a Minigit los que tienes en tus cuentas (en sus pestañas de arriba) o crea uno nuevo con "+ Nuevo proyecto".');
    } else {
      const mineTab = state.tab !== 'compartidos';
      const base = data.repositories.filter((r) => (mineTab ? r.platform === state.tab && r.mine : !r.mine) && loose(r));
      intro = mineTab
        ? `<p class="muted small">Los que solo están en ${esc(tab?.label ?? '')}. Al pasarlos a Minigit, se crean también en tus otros servicios con todo su contenido, y desde entonces Minigit los mantiene iguales. El original no se toca.</p>`
        : '<p class="muted small">Repositorios de organizaciones o de otras personas a los que tienes acceso. Puedes pasarlos a Minigit igual que los tuyos, u ocultar los que no uses.</p>';
      if (!base.length) return `${intro}${emptyState(mineTab ? 'No queda ninguno por pasar a Minigit: todos están ya en Minigit.' : 'No hay ninguno.')}`;
      // En compartidos, ocultar de una vez todos los de un grupo o persona.
      const g = mineTab ? [] : [...new Set(base.filter((r) => !r.hidden).map(groupOf))].map((x) => [x, base.filter((r) => !r.hidden && groupOf(r) === x).length]);
      if (g.length > 1) groups = `<div class="toolbar"><span class="muted small">Ocultar todos los de:</span> ${g.map(([x, n]) => `<button class="small subtle" data-act="hide-group" data-group="${esc(x)}">${esc(x)} (${n})</button>`).join(' ')}</div>`;
    }
    return `
      ${intro}
      ${groups}
      <div class="bulk-bar" id="bulk-bar">
        <label class="choice"><input type="checkbox" id="pick-all" ${items.length ? '' : 'disabled'}> <span id="pick-count">Marcar todos (${items.length})</span></label>
        <div class="bulk-actions" id="bulk-actions"></div>
      </div>
      ${items.length ? `<div class="card flush"><ul class="project-list">${items.map((x) => (x.targets ? mirrorRow(x) : repoRow(x))).join('')}</ul></div>` : '<p class="muted pad">Ningún proyecto coincide.</p>'}`;
  };

  const folderLine = (folder) => (info.local && folder ? `<div class="folder muted small path" title="${esc(folder)}">📁 ${esc(folder)}</div>` : '');

  const mirrorRow = (m) => {
    const targets = m.targets
      .map((t) => {
        const [cls, icon, text] = TARGET[t.state] ?? TARGET.ok;
        return `<span class="chip ${cls}" title="${esc(t.label)}: ${esc(text)}">${icon} ${esc(t.label)}</span>`;
      })
      .join('');
    const page = `#/espejos/${encodeURIComponent(m.name)}`;
    const problem =
      m.state === 'diverged'
        ? `Un servicio tiene cambios distintos: <a href="${page}">elige cuál vale</a>.`
        : m.state === 'pending'
          ? 'A algún servicio no le llegó el último cambio: se reintenta solo.'
          : m.state === 'outdated'
            ? 'Falta copiar el último cambio.'
            : '';
    return `
      <li>
        <input type="checkbox" class="pick" data-key="${esc(keyOf(m))}" ${picked.has(keyOf(m)) ? 'checked' : ''} aria-label="Marcar ${esc(m.name)}">
        <div class="grow">
          <a href="${page}"><strong>${esc(m.name)}</strong></a>
          ${m.archived ? '<span class="badge neutral">Archivado</span>' : ''} ${m.private === false ? '<span class="badge neutral">Público</span>' : ''}
          ${m.description ? `<div class="muted small">${esc(m.description)}</div>` : ''}
          <div class="chips">${targets}</div>
          ${problem ? `<div class="small warn-text">${problem}</div>` : ''}
          ${folderLine(m.folder)}
        </div>
      </li>`;
  };

  const repoRow = (r) => `
      <li>
        <input type="checkbox" class="pick" data-key="${esc(keyOf(r))}" ${picked.has(keyOf(r)) ? 'checked' : ''} aria-label="Marcar ${esc(r.fullName)}">
        <div class="grow">
          <strong>${esc(state.tab === 'compartidos' ? `${r.fullName} (${r.label})` : r.name)}</strong>
          <span class="badge neutral">${r.private ? 'Privado' : 'Público'}</span>
          ${r.archived ? '<span class="badge neutral">Archivado</span>' : ''}
          ${r.hidden ? '<span class="badge neutral">Oculto</span>' : ''}
          ${r.alsoIn.length ? `<span class="badge warn" title="Hay uno con el mismo nombre en ${esc(r.alsoIn.join(', '))}: al pasarlo a Minigit se usa ese mismo">También en ${esc(r.alsoIn.join(', '))}</span>` : ''}
          ${r.description ? `<div class="muted small">${esc(r.description)}</div>` : ''}
          ${folderLine(r.folder)}
        </div>
      </li>`;

  // Las acciones para lo marcado. Las que no valen para nada de lo marcado salen desactivadas, con el motivo.
  const ACTIONS = [
    { id: 'adopt', label: 'Pasar a Minigit', primary: true, for: (x) => !x.targets, why: 'Solo para repositorios que aún no están en Minigit' },
    { id: 'download', label: 'Descargar', local: true, for: (x) => !x.folder, why: 'Ya están en este ordenador' },
    { id: 'open-folder', label: 'Abrir carpeta', local: true, for: (x) => Boolean(x.folder), why: 'No están en este ordenador' },
    { id: 'link', label: 'Conectar una carpeta', local: true, one: true, for: (x) => Boolean(x.targets) && !x.folder, why: 'Marca un solo proyecto de Minigit sin carpeta' },
    { id: 'web', label: 'Abrir en la web', for: (x) => !x.targets && Boolean(x.webUrl), why: 'Solo para repositorios de una cuenta (los de Minigit: entra en su página)' },
    { id: 'archive', label: 'Archivar', for: (x) => x.archived !== true, why: 'Ya están archivados' },
    { id: 'unarchive', label: 'Desarchivar', for: (x) => x.archived === true, why: 'No hay ninguno archivado' },
    { id: 'private', label: 'Hacer privado', for: (x) => x.private !== true, why: 'Ya son privados' },
    { id: 'public', label: 'Hacer público', for: (x) => x.private !== false, why: 'Ya son públicos' },
    { id: 'hide', label: 'Ocultar', for: (x) => !x.targets && !x.hidden, why: 'Solo para repositorios de una cuenta que no estén ocultos' },
    { id: 'show', label: 'Mostrar', for: (x) => !x.targets && x.hidden, why: 'No hay ninguno oculto' },
    { id: 'retry', label: 'Reintentar', for: (x) => Boolean(x.targets) && (x.state === 'pending' || x.state === 'outdated'), why: 'No hay cambios pendientes de copiar' },
  ];

  const syncPicked = () => {
    const items = pickedItems();
    const bar = $('#bulk-actions', view);
    const count = $('#pick-count', view);
    if (count) count.textContent = items.length ? `${plural(items.length, 'marcado')}` : `Marcar todos (${visibleItems().length})`;
    $('#bulk-bar', view)?.classList.toggle('active', items.length > 0);
    if (bar) {
      bar.innerHTML = items.length
        ? `${ACTIONS.filter((a) => !a.local || info.local)
            .map((a) => {
              const ok = items.filter(a.for);
              const enabled = ok.length > 0 && (!a.one || items.length === 1);
              const n = ok.length > 1 && ok.length < items.length ? ` (${ok.length})` : '';
              return `<button class="small${a.primary && enabled ? ' primary' : ''}" data-bulk="${a.id}" ${enabled ? '' : `disabled title="${esc(a.why)}"`}>${esc(a.label)}${n}</button>`;
            })
            .join('')}<button class="small subtle" data-bulk="clear">Quitar marcas</button>`
        : '<span class="muted small">Marca uno o varios para ver qué puedes hacer con ellos.</span>';
    }
    const all = $('#pick-all', view);
    const boxes = [...view.querySelectorAll('[data-key]')];
    if (all) {
      all.checked = boxes.length > 0 && boxes.every((b) => b.checked);
      all.indeterminate = !all.checked && boxes.some((b) => b.checked);
    }
  };

  paint();
  // Un enlace puede abrir directamente la pestaña de una cuenta (por ejemplo, desde Cuentas).
  if (query.get('pestana')) {
    state.tab = query.get('pestana');
    store.set('tab', state.tab);
    history.replaceState(null, '', '#/');
    paint();
  }
  // El atajo "n" (o un enlace) abre "Nuevo proyecto".
  if (query.get('nuevo')) {
    history.replaceState(null, '', '#/');
    newProject(data, info, reload);
  }

  // Mientras se pasan proyectos a Minigit, Inicio se va actualizando solo.
  const timer = setInterval(() => {
    if (!view.isConnected) return clearInterval(timer);
    if (batch?.status === 'running' && !document.querySelector('#modal').open) void reload(false).catch(() => undefined);
  }, 3000);

  view.oninput = (e) => {
    const t = e.target;
    if (t.id === 'home-search') {
      state.query = t.value;
      $('#tab-body', view).innerHTML = body(tabs().find((x) => x.id === state.tab));
      return syncPicked();
    }
    if (t.id === 'show-archived') state.archived = t.checked;
    if (t.id === 'show-hidden') state.showHidden = t.checked;
    if (t.id === 'pick-all') {
      for (const b of view.querySelectorAll('[data-key]')) {
        b.checked = t.checked;
        if (t.checked) picked.add(b.dataset.key);
        else picked.delete(b.dataset.key);
      }
      return syncPicked();
    }
    if (t.matches('[data-key]')) {
      if (t.checked) picked.add(t.dataset.key);
      else picked.delete(t.dataset.key);
      return syncPicked();
    }
    paint();
  };

  view.onclick = (e) => {
    const tabBtn = e.target.closest('[data-tab]');
    if (tabBtn) {
      state.tab = tabBtn.dataset.tab;
      store.set('tab', state.tab);
      picked.clear();
      return paint();
    }
    const bulk = e.target.closest('[data-bulk]');
    if (bulk) return void runBulk(bulk).catch((err) => toast(err.message, true));
    const btn = e.target.closest('[data-act]');
    if (btn) return void act(btn).catch((err) => toast(err.message, true));
  };

  // Hace una acción con cada uno, uno tras otro, contando cómo va; al final dice qué falló.
  const each = async (btn, items, verb, work) => {
    const failed = [];
    await busy(btn, async () => {
      for (const [i, x] of items.entries()) {
        btn.textContent = `${verb} ${i + 1} de ${items.length}…`;
        try {
          await work(x);
        } catch (err) {
          failed.push(`${x.name}: ${err.message}`);
        }
      }
    });
    const done = items.length - failed.length;
    toast(failed.length ? `${done} de ${items.length} hechos. No se pudo: ${failed.slice(0, 3).join('; ')}${failed.length > 3 ? '…' : ''}` : `${verb}: ${plural(items.length, 'hecho', 'hechos')}`, failed.length > 0);
    picked.clear();
    await reload();
  };

  // Cambia archivado o privado de cada uno (un proyecto de Minigit, en todos sus servicios).
  const change = (x, patch) =>
    api('POST', '/api/projects/change', x.targets ? { mirror: x.name, ...patch } : { platform: x.platform, remote: x.remote, ...patch }).then((r) => {
      const bad = r.outcomes.filter((o) => o.result !== 'ok');
      if (bad.length) throw new Error(bad.map((o) => `${o.label} (${o.detail})`).join(', '));
    });

  const runBulk = async (btn) => {
    const action = ACTIONS.find((a) => a.id === btn.dataset.bulk);
    if (btn.dataset.bulk === 'clear') {
      picked.clear();
      return paint();
    }
    const items = pickedItems().filter(action.for);
    if (!items.length) return;
    const names = (list) => (list.length <= 3 ? list.map((x) => x.name).join(', ') : `${list.length} proyectos`);
    switch (action.id) {
      case 'adopt': {
        const platform = items[0].platform;
        if (items.some((r) => r.platform !== platform)) return toast('Marca repositorios de una sola cuenta cada vez.', true);
        return startBatch(platform, { label: items[0].label }, items, suggestName, async () => {
          picked.clear();
          await reload();
        });
      }
      case 'download': {
        if (!work?.path) {
          work = await chooseWorkFolder(work);
          if (!work?.path) return;
        }
        if (!confirm(`¿Descargar ${names(items)} en ${work.path}?`)) return;
        return each(btn, items, 'Descargando', (x) => api('POST', '/api/local/download', x.targets ? { mirror: x.name } : { platform: x.platform, remote: x.remote }));
      }
      case 'open-folder':
        if (items.length > 5 && !confirm(`¿Abrir ${items.length} carpetas?`)) return;
        return busy(btn, async () => {
          for (const x of items) await api('POST', '/api/local/open-folder', { path: x.folder });
        });
      case 'link':
        return linkFolder(items[0], reload);
      case 'web':
        if (items.length > 5 && !confirm(`¿Abrir ${items.length} páginas?`)) return;
        for (const x of items) await openLink(x.webUrl);
        return;
      case 'archive':
        if (!confirm(`¿Archivar ${names(items)}? Quedan de solo lectura: se pueden ver, pero no se les pueden subir cambios hasta que los desarchives. Los de Minigit, en todos sus servicios.`)) return;
        return each(btn, items, 'Archivando', (x) => change(x, { archived: true }));
      case 'unarchive':
        return each(btn, items, 'Desarchivando', (x) => change(x, { archived: false }));
      case 'private':
        return each(btn, items, 'Haciendo privado', (x) => change(x, { private: true }));
      case 'public':
        if (!confirm(`¿Hacer público ${names(items)}? Cualquiera podrá verlo y descargarlo. Los de Minigit, en todos sus servicios.`)) return;
        return each(btn, items, 'Haciendo público', (x) => change(x, { private: false }));
      case 'hide':
      case 'show':
        await api('POST', '/api/projects/hide', { remotes: items.map((r) => r.remote), hidden: action.id === 'hide' });
        for (const r of items) r.hidden = action.id === 'hide';
        picked.clear();
        paint();
        return toast(action.id === 'hide' ? `${plural(items.length, 'repositorio oculto', 'repositorios ocultos')}` : 'Vuelven a verse');
      case 'retry':
        return busy(btn, async () => {
          await api('POST', '/api/reconcile');
          toast('Reintentado');
          picked.clear();
          await reload(false);
        });
    }
  };

  const act = async (btn) => {
    switch (btn.dataset.act) {
      case 'refresh':
        return busy(btn, () => reload());
      case 'batch-dismiss':
        store.set('conversionVista', batch?.startedAt ?? null);
        return paint();
      case 'batch-cancel':
        if (!confirm('¿Parar? El proyecto que está en curso termina; los demás no se pasan.')) return;
        await api('POST', '/api/adopt-batch/cancel');
        toast('Se para al terminar el que está en curso');
        return reload(false);
      case 'new':
        return newProject(data, info, reload);
      case 'hide-group': {
        const list = data.repositories.filter((r) => !r.mine && !r.hidden && groupOf(r) === btn.dataset.group);
        if (!confirm(`¿Ocultar los ${list.length} repositorios de ${btn.dataset.group}? Siguen en su servicio: solo dejan de salir aquí (con "Ver ocultos" los vuelves a ver).`)) return;
        await api('POST', '/api/projects/hide', { remotes: list.map((r) => r.remote), hidden: true });
        for (const r of list) r.hidden = true;
        paint();
        return toast(`${plural(list.length, 'repositorio oculto', 'repositorios ocultos')}`);
      }
    }
  };

  return () => clearInterval(timer);
}

// La página de un repositorio se abre en el navegador de siempre (en la app de escritorio, no en su ventana).
async function openLink(url) {
  if ((await serverInfo()).desktop) await api('POST', '/api/desktop/open-link', { url });
  else window.open(url, '_blank', 'noopener');
}

// La carpeta de trabajo, la primera vez que hace falta (luego se cambia en Ajustes).
function chooseWorkFolder(current) {
  return new Promise((resolve) => {
    let chosen = current;
    openModal(
      `<h3>Tu carpeta de trabajo</h3>
      <p class="muted">Donde se descargan tus proyectos (cada uno en su carpeta) y donde Minigit busca los que ya tienes. Se puede cambiar en Ajustes.</p>
      <form>
        ${folderField('Carpeta', 'por ejemplo, la carpeta donde guardas tus proyectos')}
        <div class="modal-actions"><button type="button" data-action="close">Cancelar</button><button type="submit" class="primary">Guardar</button></div>
      </form>`,
      {
        onSubmit: async (fd) => {
          chosen = await api('POST', '/api/local/work-folder', { path: String(fd.get('path') ?? '').trim() });
          toast(`Carpeta de trabajo: ${chosen.path}`);
        },
        onClose: () => resolve(chosen),
      },
    );
    const form = $('#modal form');
    if (current?.home) form.path.value = `${current.home}${current.home.includes('\\') ? '\\' : '/'}Proyectos`;
    wirePicker(form, 'Elige tu carpeta de trabajo');
  });
}

/* ---------- Carpetas: Hazlo por mí ---------- */

// Un campo de ruta con su botón "Elegir carpeta…" (la ventana del sistema). Sin esa ventana, se escribe la ruta.
const folderField = (label, help) => `
  <label>${label} ${help ? `<small>${help}</small>` : ''}
    <span class="folder-pick"><input name="path" required autocomplete="off" spellcheck="false" placeholder="C:\\Users\\tú\\Proyectos\\mi-proyecto"><button type="button" data-action="pick">Elegir carpeta…</button></span>
  </label>`;

function wirePicker(form, title, onPath) {
  const button = $('[data-action="pick"]', form);
  button.onclick = () =>
    void busy(button, async () => {
      const r = await api('POST', '/api/local/pick-folder', { title });
      if (!r.supported) return toast('Este sistema no tiene la ventana para elegir carpeta: escribe la ruta.', true);
      if (!r.path) return;
      form.path.value = r.path;
      await onPath?.(r.path);
    });
  let timer;
  form.path.oninput = () => {
    clearTimeout(timer);
    timer = setTimeout(() => void onPath?.(form.path.value.trim()), 500);
  };
}

// Qué va a pasar con la carpeta elegida, en palabras normales.
async function describeFolder(form, path) {
  const box = $('#folder-preview', form);
  const submit = $('[type=submit]', form);
  if (!path) {
    box.innerHTML = '';
    return null;
  }
  box.innerHTML = '<p class="muted small">Mirando la carpeta…</p>';
  try {
    const p = await api('POST', '/api/local/preview-folder', { path });
    submit.disabled = Boolean(p.blocked);
    box.innerHTML = p.blocked
      ? `<p class="note">${esc(p.blocked)}</p>`
      : `${
          p.isRepo
            ? `<p class="small">Esta carpeta ya usa git${p.branch ? ` (rama <code>${esc(p.branch)}</code>)` : ''}. Su <code>origin</code> pasará a ser Minigit${p.remotes.some((r) => r.name === 'origin') ? ' (el de ahora se guarda como "plataforma")' : ''} y se subirán sus ramas.${p.files ? ` Tiene ${plural(p.files, 'cambio')} sin guardar: no se tocan.` : ''}</p>`
            : `<p class="small">Esta carpeta aún no usa git. Se guardará en un primer commit con <strong>${plural(p.files, 'archivo')}</strong>${p.sample.length ? ` (${p.sample.slice(0, 4).map(esc).join(', ')}${p.files > 4 ? '…' : ''})` : ''} y se subirá.</p>
               <label>Mensaje del primer commit <input name="message" value="Primer commit" maxlength="200"></label>`
        }
        ${p.warnings.map((w) => `<p class="note">${esc(w)}</p>`).join('')}`;
    return p;
  } catch (err) {
    box.innerHTML = `<p class="note">${esc(err.message)}</p>`;
    submit.disabled = true;
    return null;
  }
}

function linkFolder(m, done) {
  openModal(
    `<h3>Conectar una carpeta a ${esc(m.name)}</h3>
    <p class="muted">Elige la carpeta de este ordenador donde trabajas en este proyecto. Minigit la conecta: a partir de ahí, tus <code>git push</code> van a Minigit y él los copia a todos tus servicios.</p>
    <form>
      ${folderField('Carpeta del proyecto', '')}
      <div id="folder-preview"></div>
      <details class="small"><summary>Prefiero hacerlo yo</summary>
        <p class="muted">En la carpeta del proyecto (si aún no usa git, antes <code>git init</code>, <code>git add .</code> y <code>git commit -m "Primer commit"</code>):</p>
        <pre class="cmd">git remote rename origin plataforma
git remote add origin ${esc(quote(m.pushUrl))}
git push -u origin --all
git push origin --tags</pre>
      </details>
      <div class="modal-actions"><button type="button" data-action="close">Cancelar</button><button type="submit" class="primary">Hazlo por mí</button></div>
    </form>`,
    {
      onSubmit: async (fd) => {
        await api('POST', '/api/local/link-folder', { path: String(fd.get('path') ?? '').trim(), mirror: m.name, message: String(fd.get('message') ?? '') });
        toast(`Carpeta conectada a ${m.name}`);
        await done();
      },
    },
  );
  const form = $('#modal form');
  wirePicker(form, `Elige la carpeta de ${m.name}`, (path) => describeFolder(form, path));
}

/* ---------- Nuevo proyecto ---------- */

function newProject(data, info, done) {
  const accounts = data.accounts.filter((a) => !a.error);
  if (!accounts.length) return toast('Conecta antes tus cuentas en Cuentas.', true);
  openModal(
    `<h3>Nuevo proyecto</h3>
    <p class="muted">Minigit lo crea en tus servicios sin que tengas que entrar en ellos${info.local ? ' y, si eliges una carpeta, la deja conectada y sube lo que tenga' : ''}.</p>
    <form>
      <label>Nombre <small>minúsculas, números, punto, guion o guion bajo</small><input name="name" required maxlength="64" pattern="[a-z0-9][a-z0-9._\\-]*" autocomplete="off"></label>
      <label>Descripción <small>opcional</small><input name="description" maxlength="300" autocomplete="off"></label>
      <fieldset class="choices"><legend>Dónde</legend>
        ${accounts.map((a) => `<label class="choice"><input type="checkbox" name="to:${esc(a.platform)}" checked> ${esc(a.label)}${a.login ? ` · ${esc(a.login)}` : ''}</label>`).join('')}
      </fieldset>
      <label class="choice"><input type="checkbox" name="private" checked> Privado (solo lo ves tú y quien invites)</label>
      ${info.local ? `${folderField('Carpeta de tu ordenador', 'opcional: la de un proyecto que ya tengas, o una vacía')}<div id="folder-preview"></div>` : ''}
      <div class="modal-actions"><button type="button" data-action="close">Cancelar</button><button type="submit" class="primary">Crear proyecto</button></div>
    </form>`,
    {
      onSubmit: async (fd) => {
        const name = String(fd.get('name') ?? '').trim();
        const platforms = accounts.filter((a) => fd.get(`to:${a.platform}`)).map((a) => ({ platform: a.platform }));
        if (!platforms.length) throw new Error('Elige al menos un servicio.');
        await api('POST', '/api/mirrors', { name, create: { private: Boolean(fd.get('private')), description: String(fd.get('description') ?? ''), platforms } });
        const path = String(fd.get('path') ?? '').trim();
        if (path) {
          try {
            await api('POST', '/api/local/link-folder', { path, mirror: name, message: String(fd.get('message') ?? '') });
          } catch (err) {
            toast(`Proyecto ${name} creado, pero la carpeta no se pudo conectar: ${err.message}. Usa "Conectar una carpeta".`, true);
            await done();
            return;
          }
        }
        toast(`Proyecto ${name} creado${path ? ' y conectado a tu carpeta' : ''}`);
        await done();
      },
    },
  );
  const form = $('#modal form');
  if (info.local) {
    // La carpeta es opcional: sin ella no hay nada que comprobar.
    form.path.required = false;
    wirePicker(form, 'Elige la carpeta del proyecto', async (path) => {
      await describeFolder(form, path);
      if (path && !form.name.value) form.name.value = suggestName(path.split(/[\\/]/).filter(Boolean).pop() ?? '');
      if (!path) $('[type=submit]', form).disabled = false;
    });
  }
}

