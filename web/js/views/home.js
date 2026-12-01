// Inicio: tus proyectos. Una pestaña con los que lleva Minigit, una por cada cuenta conectada (los que aún solo
// están allí) y otra con los compartidos contigo. Desde aquí se pasan a Minigit, se archivan y se conectan a una
// carpeta de este ordenador ("Hazlo por mí"), sin entrar nunca en la web de cada servicio.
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
  // Lo que se ocultó antes en esta ventana pasa a guardarse en Minigit (así no se pierde).
  const old = store.get('ocultos', []);
  if (Array.isArray(old) && old.length) {
    await api('POST', '/api/projects/hide', { remotes: old, hidden: true }).catch(() => undefined);
    store.set('ocultos', []);
    data = await api('GET', '/api/projects');
  }
  // El grupo (o la persona) de un repositorio: lo primero de su nombre completo.
  const groupOf = (r) => r.fullName.split('/')[0];
  const picked = new Set();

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

  const paint = () => {
    const all = tabs();
    if (!all.some((t) => t.id === state.tab)) state.tab = 'minigit';
    const tab = all.find((t) => t.id === state.tab);
    view.innerHTML = `
      <div class="intro">
        <div><h2>Tus proyectos</h2><p>Los que lleva Minigit se mantienen iguales en todos tus servicios. Los demás, pásalos a Minigit cuando quieras.</p></div>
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
      <div id="tab-body">${state.tab === 'minigit' ? minigitTab() : repoTab(tab)}</div>`;
    syncPicked();
  };

  const minigitTab = () => {
    const list = data.mirrors.filter((m) => (state.archived || !m.archived) && (matches(m.name) || matches(m.description)));
    if (!data.mirrors.length) {
      return emptyState(
        'Todavía no hay proyectos en Minigit. Pasa a Minigit los que tienes en tus cuentas (en sus pestañas de arriba) o crea uno nuevo con "+ Nuevo proyecto".',
      );
    }
    if (!list.length) return '<p class="muted pad">Ningún proyecto coincide.</p>';
    return `<div class="card flush"><ul class="project-list">${list.map(mirrorRow).join('')}</ul></div>`;
  };

  const mirrorRow = (m) => {
    const targets = m.targets
      .map((t) => {
        const [cls, icon, text] = TARGET[t.state] ?? TARGET.ok;
        return `<span class="chip ${cls}" title="${esc(t.label)}: ${esc(text)}">${icon} ${esc(t.label)}</span>`;
      })
      .join('');
    const problem = m.state === 'diverged' ? 'Un servicio tiene cambios distintos: elige cuál vale.' : m.state === 'pending' ? 'A algún servicio no le llegó el último cambio: se reintenta solo.' : m.state === 'outdated' ? 'Falta copiar el último cambio.' : '';
    const folder = info.local
      ? m.folder
        ? `<span class="muted small path" title="${esc(m.folder)}">📁 ${esc(m.folder)}</span> <button class="small" data-act="open-folder" data-path="${esc(m.folder)}">Abrir carpeta</button>`
        : `<span class="muted small">Sin carpeta en este ordenador</span> <button class="small" data-act="link" data-mirror="${esc(m.name)}">Conectar una carpeta</button> <button class="small" data-act="clone" data-mirror="${esc(m.name)}">Bajar a mi ordenador</button>`
      : '';
    return `
      <li>
        <div class="grow">
          <a href="#/espejos/${encodeURIComponent(m.name)}"><strong>${esc(m.name)}</strong></a>
          ${m.archived ? '<span class="badge neutral">Archivado</span>' : ''} ${m.private === false ? '<span class="badge neutral">Público</span>' : ''}
          ${m.description ? `<div class="muted small">${esc(m.description)}</div>` : ''}
          <div class="chips">${targets}</div>
          ${problem ? `<div class="small warn-text">${esc(problem)}</div>` : ''}
          ${folder ? `<div class="folder">${folder}</div>` : ''}
        </div>
        <div class="row-actions">
          ${m.state === 'diverged' ? `<a class="button small primary" href="#/espejos/${encodeURIComponent(m.name)}">Elegir cuál vale</a>` : ''}
          ${m.state === 'pending' || m.state === 'outdated' ? `<button class="small primary" data-act="retry">Reintentar ahora</button>` : ''}
          <button class="small subtle" data-act="archive" data-mirror="${esc(m.name)}" data-archived="${m.archived ? '0' : '1'}">${m.archived ? 'Desarchivar' : 'Archivar'}</button>
        </div>
      </li>`;
  };

  const repoTab = (tab) => {
    if (tab?.error) return `<div class="result err">No se pudo leer ${esc(tab.label)}: ${esc(tab.error)}. Revisa su token en <a href="#/cuentas">Cuentas</a>.</div>`;
    const mineTab = state.tab !== 'compartidos';
    const base = data.repositories.filter((r) => (mineTab ? r.platform === state.tab && r.mine : !r.mine) && loose(r));
    const visible = base.filter((r) => (state.showHidden || !r.hidden) && (matches(r.fullName) || matches(r.description)));
    // En compartidos, ocultar de una vez todos los de un grupo o persona.
    const groups = mineTab ? [] : [...new Set(base.filter((r) => !r.hidden).map(groupOf))].map((g) => [g, base.filter((r) => !r.hidden && groupOf(r) === g).length]);
    const intro = mineTab
      ? `<p class="muted small">Los que solo están en ${esc(tab?.label ?? '')}. Al pasarlos a Minigit, se crean también en tus otros servicios con todo su contenido, y desde entonces Minigit los mantiene iguales. El original no se toca.</p>`
      : '<p class="muted small">Repositorios de organizaciones o de otras personas a los que tienes acceso. Puedes pasarlos a Minigit igual que los tuyos, u ocultar los que no uses.</p>';
    if (!base.length) return `${intro}${emptyState(mineTab ? 'No queda ninguno por pasar a Minigit: todos están ya en Minigit.' : 'No hay ninguno.')}`;
    return `
      ${intro}
      ${groups.length > 1 ? `<div class="toolbar"><span class="muted small">Ocultar todos los de:</span> ${groups.map(([g, n]) => `<button class="small subtle" data-act="hide-group" data-group="${esc(g)}">${esc(g)} (${n})</button>`).join(' ')}</div>` : ''}
      <div class="toolbar">
        <label class="choice"><input type="checkbox" id="pick-all"> Marcar todos (${visible.length})</label>
        <button class="primary" id="convert-picked" disabled>Pasar marcados a Minigit</button>
      </div>
      ${visible.length ? `<div class="card flush"><ul class="project-list">${visible.map(repoRow).join('')}</ul></div>` : '<p class="muted pad">Ningún proyecto coincide.</p>'}`;
  };

  const repoRow = (r) => {
    const i = data.repositories.indexOf(r);
    return `
      <li>
        <input type="checkbox" class="pick" data-pick="${i}" ${picked.has(r.remote) ? 'checked' : ''} aria-label="Marcar ${esc(r.fullName)}">
        <div class="grow">
          <strong>${esc(state.tab === 'compartidos' ? `${r.fullName} (${r.label})` : r.name)}</strong>
          <span class="badge neutral">${r.private ? 'Privado' : 'Público'}</span>
          ${r.archived ? '<span class="badge neutral">Archivado</span>' : ''}
          ${r.hidden ? '<span class="badge neutral">Oculto</span>' : ''}
          ${r.alsoIn.length ? `<span class="badge warn" title="Hay uno con el mismo nombre en ${esc(r.alsoIn.join(', '))}: al pasarlo a Minigit se usa ese mismo">También en ${esc(r.alsoIn.join(', '))}</span>` : ''}
          ${r.description ? `<div class="muted small">${esc(r.description)}</div>` : ''}
        </div>
        <div class="row-actions">
          <button class="small primary" data-act="adopt-one" data-index="${i}">Pasar a Minigit</button>
          <button class="small subtle" data-act="archive" data-index="${i}" data-archived="${r.archived ? '0' : '1'}">${r.archived ? 'Desarchivar' : 'Archivar'}</button>
          ${state.tab === 'compartidos' || r.hidden ? `<button class="small subtle" data-act="hide" data-index="${i}">${r.hidden ? 'Mostrar' : 'Ocultar'}</button>` : ''}
        </div>
      </li>`;
  };

  const syncPicked = () => {
    const button = $('#convert-picked', view);
    if (button) {
      button.disabled = picked.size === 0;
      button.textContent = picked.size ? `Pasar ${picked.size} a Minigit` : 'Pasar marcados a Minigit';
    }
    const all = $('#pick-all', view);
    const boxes = [...view.querySelectorAll('[data-pick]')];
    if (all) {
      all.checked = boxes.length > 0 && boxes.every((b) => b.checked);
      all.indeterminate = !all.checked && boxes.some((b) => b.checked);
    }
  };

  // Pasar a Minigit: la misma conversión en segundo plano para uno o para muchos.
  const adopt = (repos) => {
    const platform = repos[0].platform;
    if (repos.some((r) => r.platform !== platform)) return toast('Marca proyectos de una sola cuenta cada vez.', true);
    return startBatch(platform, { label: repos[0].label }, repos, suggestName, async () => {
      picked.clear();
      await reload();
    });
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
      const body = $('#tab-body', view);
      body.innerHTML = state.tab === 'minigit' ? minigitTab() : repoTab(tabs().find((x) => x.id === state.tab));
      return syncPicked();
    }
    if (t.id === 'show-archived') state.archived = t.checked;
    if (t.id === 'show-hidden') state.showHidden = t.checked;
    if (t.id === 'pick-all') {
      for (const b of view.querySelectorAll('[data-pick]')) {
        const r = data.repositories[Number(b.dataset.pick)];
        if (t.checked) picked.add(r.remote);
        else picked.delete(r.remote);
      }
    }
    if (t.matches('[data-pick]')) {
      const r = data.repositories[Number(t.dataset.pick)];
      if (t.checked) picked.add(r.remote);
      else picked.delete(r.remote);
      return syncPicked();
    }
    paint();
    if (t.id === 'home-search') $('#home-search', view)?.focus();
  };

  view.onclick = (e) => {
    const tabBtn = e.target.closest('[data-tab]');
    if (tabBtn) {
      state.tab = tabBtn.dataset.tab;
      store.set('tab', state.tab);
      picked.clear();
      return paint();
    }
    const btn = e.target.closest('[data-act]');
    if (btn) return void act(btn).catch((err) => toast(err.message, true));
    if (e.target.closest('#convert-picked')) return void adopt(data.repositories.filter((r) => picked.has(r.remote))).catch((err) => toast(err.message, true));
  };

  // Ocultar o mostrar: se guarda en Minigit y se ve al momento.
  const hide = async (repos, value) => {
    await api('POST', '/api/projects/hide', { remotes: repos.map((r) => r.remote), hidden: value });
    for (const r of data.repositories) if (repos.includes(r)) r.hidden = value;
    paint();
    toast(value ? `${plural(repos.length, 'repositorio oculto', 'repositorios ocultos')}` : 'Vuelve a verse');
  };

  const act = async (btn) => {
    const repo = btn.dataset.index !== undefined ? data.repositories[Number(btn.dataset.index)] : null;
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
      case 'retry':
        return busy(btn, async () => {
          await api('POST', '/api/reconcile');
          toast('Reintentado');
          await reload(false);
        });
      case 'adopt-one':
        return adopt([repo]);
      case 'hide':
        return hide([repo], !repo.hidden);
      case 'hide-group': {
        const list = data.repositories.filter((r) => !r.mine && !r.hidden && groupOf(r) === btn.dataset.group);
        if (!confirm(`¿Ocultar los ${list.length} repositorios de ${btn.dataset.group}? Siguen en su servicio: solo dejan de salir aquí (con "Ver ocultos" los vuelves a ver).`)) return;
        return hide(list, true);
      }
      case 'archive': {
        const archived = btn.dataset.archived === '1';
        const what = btn.dataset.mirror ? `el proyecto ${btn.dataset.mirror} en todos sus servicios` : repo.fullName;
        if (archived && !confirm(`¿Archivar ${what}? Queda de solo lectura: se puede ver, pero no se le pueden subir cambios hasta que lo desarchives.`)) return;
        return busy(btn, async () => {
          const r = await api('POST', '/api/projects/archive', btn.dataset.mirror ? { mirror: btn.dataset.mirror, archived } : { platform: repo.platform, remote: repo.remote, archived });
          const failed = r.outcomes.filter((o) => o.result !== 'ok');
          toast(failed.length ? `No se pudo en ${failed.map((o) => `${o.label} (${o.detail})`).join(', ')}` : archived ? 'Archivado' : 'Desarchivado', failed.length > 0);
          await reload();
        });
      }
      case 'open-folder':
        return busy(btn, () => api('POST', '/api/local/open-folder', { path: btn.dataset.path }));
      case 'link':
        return linkFolder(data.mirrors.find((m) => m.name === btn.dataset.mirror), reload);
      case 'clone':
        return cloneProject(data.mirrors.find((m) => m.name === btn.dataset.mirror), reload);
    }
  };

  return () => clearInterval(timer);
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

function cloneProject(m, done) {
  openModal(
    `<h3>Bajar ${esc(m.name)} a este ordenador</h3>
    <p class="muted">Minigit crea una carpeta <strong>${esc(m.name)}</strong> con el proyecto dentro, ya conectada: tus <code>git push</code> irán a Minigit.</p>
    <form>
      ${folderField('Dónde ponerla', 'la carpeta del proyecto se crea dentro')}
      <label>Nombre de la carpeta <input name="folder" value="${esc(m.name)}" maxlength="200"></label>
      <details class="small"><summary>Prefiero hacerlo yo</summary>
        <pre class="cmd">git clone ${esc(quote(m.pushUrl))}</pre>
      </details>
      <div class="modal-actions"><button type="button" data-action="close">Cancelar</button><button type="submit" class="primary">Hazlo por mí</button></div>
    </form>`,
    {
      onSubmit: async (fd) => {
        const p = await api('POST', '/api/local/clone', { mirror: m.name, parent: String(fd.get('path') ?? '').trim(), folder: String(fd.get('folder') ?? '').trim() });
        toast(`Bajado en ${p.path}`);
        await done();
      },
    },
  );
  wirePicker($('#modal form'), 'Elige dónde poner el proyecto');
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

