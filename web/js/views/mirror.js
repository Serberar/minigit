// Página de un espejo, con pestañas. Cada pestaña es una función que pinta su parte; los puntos siguientes
// de la hoja de ruta añaden las suyas aquí.
import {
  $,
  api,
  badge,
  busy,
  esc,
  failures,
  KIND,
  mirrorPath,
  openModal,
  outcomeList,
  serverInfo,
  outdatedBadge,
  overallStatus,
  plural,
  RESULT,
  short,
  toast,
  when,
} from '../core.js';
import { go } from '../router.js';
import { codeTab, commitsTab, tagsTab } from './explore.js';
import { issuesTab, pullsTab } from './issues.js';
import { peopleTab } from './people.js';
import { renderRepoSettings } from './repo-settings.js';
import { shareMirror } from './share.js';

export const TABS = [
  { id: 'ramas', label: 'Ramas', render: branchesTab },
  { id: 'codigo', label: 'Código', render: codeTab },
  { id: 'commits', label: 'Commits', render: commitsTab },
  { id: 'etiquetas', label: 'Etiquetas', render: tagsTab },
  { id: 'issues', label: 'Issues', render: issuesTab },
  { id: 'pull-requests', label: 'Pull requests', render: pullsTab },
  { id: 'personas', label: 'Personas', render: peopleTab },
  { id: 'configuracion', label: 'Configuración', render: settingsTab },
];

export async function mirrorPage({ name, tab = 'ramas', arg, query = new URLSearchParams() }, view) {
  const active = TABS.find((t) => t.id === tab) ?? TABS[0];
  const m = await api('GET', mirrorPath(name));
  const outdated = m.branches.some((b) => b.outdated);
  view.innerHTML = `
    <nav class="crumbs" aria-label="Ruta"><a href="#/">Inicio</a> <span aria-hidden="true">/</span> <span>${esc(m.name)}</span></nav>
    <div class="repo-head">
      <div>
        <h2>${esc(m.name)} ${badge(overallStatus(m))}</h2>
        <p class="muted desc">${m.targets.map((t) => esc(t.label)).join(' · ')} · creado el ${esc(when(m.createdAt))}</p>
      </div>
      <div class="actions">
        ${outdated ? '<button class="primary" data-action="sync">Sincronizar</button>' : ''}
        <button data-action="share">Compartir</button>
        <button data-action="refresh" title="Actualizar (r)">Actualizar</button>
      </div>
    </div>
    <div class="tabs" role="tablist">
      ${TABS.map((t) => `<a role="tab" href="#/espejos/${encodeURIComponent(m.name)}/${t.id}" class="tab${t === active ? ' active' : ''}" aria-selected="${t === active}">${t.label}</a>`).join('')}
    </div>
    <div id="tab-body" role="tabpanel"><p class="muted loading">Cargando…</p></div>`;

  const reload = () => mirrorPage({ name: m.name, tab: active.id, arg, query }, view);
  view.onclick = (e) => {
    const btn = e.target.closest('[data-action]');
    if (!btn) return;
    if (btn.dataset.action === 'refresh') return void busy(btn, reload);
    if (btn.dataset.action === 'share') return void busy(btn, () => shareMirror(m));
    if (btn.dataset.action === 'sync') {
      return void busy(btn, async () => {
        const r = await api('POST', `${mirrorPath(m.name)}/sync`);
        const bad = r.branches.filter((b) => b.status !== 'in_sync').length + r.errors.length;
        toast(bad === 0 ? `${plural(r.branches.length, 'rama replicada', 'ramas replicadas')}` : `${plural(bad, 'rama')} siguen sin poder replicarse`, bad > 0);
        await reload();
      });
    }
    const handler = actions[btn.dataset.action];
    if (handler) handler(btn, m, reload);
  };
  view.onsubmit = (e) => {
    const handler = forms[e.target.id];
    if (!handler) return;
    e.preventDefault();
    handler(e.target, m, reload);
  };
  await active.render(m, $('#tab-body', view), reload, { query, arg });
}

/* ---------- Ramas ---------- */

async function branchesTab(m, body) {
  const local = (await serverInfo().catch(() => ({ local: false }))).local;
  body.innerHTML =
    m.branches.length === 0
      ? `${migrationCard(m)}${pushHelp(m, local)}`
      : `<div class="repo-layout"><div class="col">${m.branches.map((b) => branchCard(b, m.name)).join('')}</div><div class="col">${pushHelp(m, local)}</div></div>`;
}

function pushHelp(m, local) {
  const url = /\s/.test(m.pushUrl) ? `"${m.pushUrl}"` : m.pushUrl;
  return `
    <div class="card">
      <h3>Cómo subir cambios</h3>
      <p class="muted">Añade Minigit como remoto en tu proyecto y haz push ahí. Minigit lo replica en todas las plataformas y te muestra el resultado en la propia salida de git.</p>
      <div class="cmd">git remote add minigit ${esc(url)}
git push minigit main</div>
      <button class="link" data-action="copy" data-text="git remote add minigit ${esc(url)}">Copiar</button>
      ${local ? '<div class="acc-foot"><button data-action="clone-here">Clonar en este equipo</button></div>' : ''}
    </div>`;
}

function migrationCard(m) {
  return `
    <div class="card">
      <h3>Primera migración</h3>
      <p class="muted">Si el proyecto ya existe en una de las plataformas, Minigit trae todas sus ramas y etiquetas y las copia en las demás, sin sobrescribir nada. Así cada rama empieza con su referencia común.</p>
      <p class="muted">Si el proyecto es nuevo, sáltate este paso y haz tu primer push a Minigit.</p>
      <form id="migrate" class="inline-form">
        <select name="source" aria-label="Plataforma de origen">${m.targets.map((t) => `<option value="${esc(t.platform)}">${esc(t.label)}</option>`).join('')}</select>
        <button type="submit" class="primary">Migrar desde aquí</button>
      </form>
    </div>`;
}

function branchCard(b, mirrorName) {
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
        : `No se pudo replicar en ${esc(failed)}. Minigit lo reintentará solo; también puedes reintentarlo ahora.`;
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
      ${pending}
      ${history}
      <div class="actions spaced-top">
        <a class="button small" href="#/espejos/${encodeURIComponent(mirrorName)}/codigo?ref=${encodeURIComponent(b.branch)}">Código</a>
        <a class="button small" href="#/espejos/${encodeURIComponent(mirrorName)}/commits?ref=${encodeURIComponent(b.branch)}">Commits</a>
        <button class="danger subtle" data-action="delete-branch" data-branch="${esc(b.branch)}">Borrar rama</button>
      </div>
    </div>`;
}

function historyItem(e) {
  const results = e.outcomes.map((o) => `${o.label} ${RESULT[o.result]}`).join(' · ');
  return `<li><code class="sha">${short(e.commit)}</code> ${badge(e.status)} <span>${KIND[e.kind] ?? esc(e.kind)}</span> <span class="muted">${esc(results)} · ${esc(when(e.at))}</span></li>`;
}

/* ---------- Configuración ---------- */

async function settingsTab(m, body, reload) {
  const hooks = await api('GET', `${mirrorPath(m.name)}/webhooks`).catch(() => []);
  body.innerHTML = `
    <div id="repo-settings" class="spaced-bottom"><p class="muted loading">Consultando las plataformas…</p></div>
    <div class="repo-layout">
      <div class="col">
        <div class="card">
          <h3>Plataformas</h3>
          ${m.targets.map((t) => `<div class="acc-row"><div class="grow"><div class="label">${esc(t.label)}</div><div class="path">${esc(t.remote)}</div></div></div>`).join('')}
          <div class="acc-foot">
            <button data-action="edit-mirror">Cambiar plataformas</button>
            <button data-action="tags">Reenviar etiquetas</button>
          </div>
        </div>
        ${webhooksCard(hooks)}
      </div>
      <div class="col">
        <div class="card danger-zone">
          <h3>Zona peligrosa</h3>
          <div class="acc-row"><div class="grow"><div class="label">Renombrar el espejo</div><div class="muted small">Cambia la dirección para hacer push a Minigit.</div></div><button data-action="rename-mirror">Renombrar</button></div>
          <div class="acc-row"><div class="grow"><div class="label">Borrar una etiqueta</div><div class="muted small">En Minigit y en todas las plataformas.</div></div><button data-action="delete-tag">Borrar etiqueta</button></div>
          <div class="acc-row"><div class="grow"><div class="label">Borrar el espejo</div><div class="muted small">Los repositorios de las plataformas no se tocan.</div></div><button class="danger" data-action="delete-mirror">Borrar</button></div>
        </div>
      </div>
    </div>`;
  // Se pide después de pintar la pestaña: va a las plataformas y tarda.
  const slot = body.querySelector('#repo-settings');
  await renderRepoSettings(m, slot, reload).catch((err) => {
    slot.innerHTML = `<div class="result err">${esc(err.message)}</div>`;
  });
}

// Lo que hay que configurar en cada plataforma para que avise a Minigit de los push hechos directamente en ella.
function webhooksCard(hooks) {
  if (!hooks.length) return '';
  return `
    <div class="card">
      <h3>Avisos de las plataformas</h3>
      <p class="muted">Para que un push hecho directamente en una plataforma llegue a las demás, cada plataforma necesita un webhook de push con esta dirección y su secreto (tipo de contenido JSON). Minigit puede crearlos por ti; sin ellos, consulta las plataformas cada pocos minutos.</p>
      ${hooks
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
        .join('')}
      <div class="acc-foot"><button data-action="configure-webhooks">Configurarlos automáticamente</button></div>
    </div>`;
}

/* ---------- Acciones ---------- */

const forms = {
  migrate(form, m, reload) {
    const source = new FormData(form).get('source');
    busy(form.querySelector('[type=submit]'), async () => {
      const r = await api('POST', `${mirrorPath(m.name)}/migrate`, { source });
      const synced = r.branches.filter((b) => b.status === 'in_sync').length;
      const tagsOk = r.tags.every((t) => t.result === 'ok');
      const allOk = synced === r.branches.length && tagsOk;
      toast(
        allOk
          ? `Migración completa: ${plural(synced, 'rama')} y sus etiquetas`
          : `Migración con avisos: ${synced} de ${r.branches.length} ramas sincronizadas${tagsOk ? '' : '; algunas etiquetas no se copiaron'}`,
        !allOk,
      );
      await reload();
    });
  },
};

const actions = {
  copy(btn) {
    void navigator.clipboard?.writeText(btn.dataset.text).then(() => toast('Copiado'));
  },
  reveal(btn) {
    const code = btn.parentElement.querySelector('code.secret');
    const shown = btn.textContent === 'Ocultar';
    code.textContent = shown ? '••••••••' : code.dataset.secret;
    btn.textContent = shown ? 'Mostrar' : 'Ocultar';
  },
  retry(btn, m, reload) {
    void busy(btn, async () => {
      const r = await api('POST', `${mirrorPath(m.name)}/retry`, { branch: btn.dataset.branch });
      toast(r.status === 'in_sync' ? 'Sincronizado en todas las plataformas' : 'Sigue sin poder replicarse', r.status !== 'in_sync');
      await reload();
    });
  },
  tags(btn, m) {
    void busy(btn, async () => {
      const r = await api('POST', `${mirrorPath(m.name)}/tags`);
      const failed = r.outcomes.filter((o) => o.result !== 'ok');
      toast(failed.length === 0 ? 'Etiquetas enviadas a todas las plataformas' : `No se pudieron enviar a ${failed.map((o) => o.label).join(', ')}: ${failed[0].detail}`, failed.length > 0);
    });
  },
  'configure-webhooks'(btn, m, reload) {
    void busy(btn, async () => {
      const r = await api('POST', `${mirrorPath(m.name)}/webhooks`);
      const failed = r.filter((o) => o.result !== 'ok');
      toast(failed.length === 0 ? 'Webhooks configurados en todas las plataformas' : failed.map((o) => `${o.label}: ${o.detail}`).join(' · '), failed.length > 0);
      await reload();
    });
  },
  resolve(btn, m, reload) {
    void busy(btn, async () => openResolve(m, await api('POST', `${mirrorPath(m.name)}/resolution`, { branch: btn.dataset.branch }), reload));
  },
  async 'clone-here'(btn, m) {
    const projects = await busy(btn, () => api('GET', '/api/local/projects'));
    if (!projects) return;
    openModal(
      `<h2>Clonar ${esc(m.name)} en este equipo</h2>
      <p class="muted">Se crea una carpeta con el proyecto. Su remoto <code>origin</code> será Minigit: cada push se replica en todas las plataformas.</p>
      <form>
        <label>Dentro de la carpeta <input name="parent" required value="${esc(projects.home)}" autocomplete="off"></label>
        <label>Nombre de la carpeta nueva <input name="folder" value="${esc(m.name)}" maxlength="200" autocomplete="off"></label>
        <div class="modal-actions">
          <button type="button" data-action="close">Cancelar</button>
          <button type="submit" class="primary">Clonar</button>
        </div>
      </form>`,
      {
        onSubmit: async (data) => {
          const p = await api('POST', '/api/local/clone', { mirror: m.name, parent: String(data.get('parent') ?? ''), folder: String(data.get('folder') ?? '') });
          toast(`Clonado en ${p.path}`);
        },
      },
    );
  },
  'delete-tag-name'(btn, m, reload) {
    void busy(btn, async () => openDeleteRef(m, await api('POST', `${mirrorPath(m.name)}/delete-preview`, { kind: 'tag', name: btn.dataset.tag }), reload));
  },
  'delete-branch'(btn, m, reload) {
    void busy(btn, async () => openDeleteRef(m, await api('POST', `${mirrorPath(m.name)}/delete-preview`, { kind: 'branch', name: btn.dataset.branch }), reload));
  },
  'delete-tag'(_btn, m, reload) {
    openModal(
      `<h2>Borrar una etiqueta</h2>
      <form>
        <label>Etiqueta <input name="name" required autocomplete="off" placeholder="v1.0.0"></label>
        <div class="modal-actions">
          <button type="button" data-action="close">Cancelar</button>
          <button type="submit" class="primary">Ver dónde está</button>
        </div>
      </form>`,
      {
        onSubmit: async (data) => {
          const preview = await api('POST', `${mirrorPath(m.name)}/delete-preview`, { kind: 'tag', name: String(data.get('name')).trim() });
          openDeleteRef(m, preview, reload);
        },
      },
    );
  },
  async 'edit-mirror'(btn, m, reload) {
    const connectors = await busy(btn, () => api('GET', '/api/connectors'));
    if (!connectors) return;
    openModal(
      `<h2>Plataformas de ${esc(m.name)}</h2>
      <p class="muted">Deja vacía una plataforma para quitarla. Al guardar, Minigit reenvía todas las ramas a las plataformas que queden.</p>
      <form>
        ${connectors
          .map((c) => {
            const t = m.targets.find((x) => x.platform === c.id);
            return `<label>${esc(c.label)}<input name="remote:${esc(c.id)}" value="${esc(t?.remote ?? '')}" placeholder="${esc(c.urlExample)}" autocomplete="off"></label>`;
          })
          .join('')}
        <div class="modal-actions">
          <button type="button" data-action="close">Cancelar</button>
          <button type="submit" class="primary">Guardar</button>
        </div>
      </form>`,
      {
        onSubmit: async (data) => {
          const targets = connectors
            .map((c) => ({ platform: c.id, remote: String(data.get(`remote:${c.id}`) ?? '').trim() }))
            .filter((t) => t.remote);
          const r = await api('PUT', mirrorPath(m.name), { targets });
          const note = failures(r);
          toast(note ? `Plataformas guardadas. ${note}` : 'Plataformas guardadas', Boolean(note));
          await reload();
        },
      },
    );
  },
  'rename-mirror'(_btn, m) {
    openModal(
      `<h2>Renombrar ${esc(m.name)}</h2>
      <p class="muted">Cambia la dirección para hacer push a Minigit: habrá que actualizar el remoto en tus clones.</p>
      <form>
        <label>Nombre nuevo <input name="name" required maxlength="64" value="${esc(m.name)}" autocomplete="off"></label>
        <div class="modal-actions">
          <button type="button" data-action="close">Cancelar</button>
          <button type="submit" class="primary">Renombrar</button>
        </div>
      </form>`,
      {
        onSubmit: async (data) => {
          const r = await api('POST', `${mirrorPath(m.name)}/rename`, { name: data.get('name') });
          toast(failures(r) || 'Espejo renombrado');
          go(`/espejos/${encodeURIComponent(r.mirror.name)}/configuracion`);
        },
      },
    );
  },
  'delete-mirror'(_btn, m) {
    openModal(
      `<h2>Borrar ${esc(m.name)}</h2>
      <p class="muted">Se borran de Minigit su repositorio, su estado y sus secretos, y se quitan los webhooks de las plataformas. Los repositorios de las plataformas no se tocan.</p>
      <form>
        <label>Escribe <code>${esc(m.name)}</code> para confirmar <input name="confirm" required autocomplete="off"></label>
        <div class="modal-actions">
          <button type="button" data-action="close">Cancelar</button>
          <button type="submit" class="danger">Borrar espejo</button>
        </div>
      </form>`,
      {
        onSubmit: async (data) => {
          const r = await api('DELETE', mirrorPath(m.name), { confirm: data.get('confirm') });
          toast(failures(r) || `Espejo ${r.deleted} borrado`);
          go('/');
        },
      },
    );
  },
};

// Resolver una divergencia: qué versión conservar y, de cada opción, qué commits se perderían y dónde.
function openResolve(m, p, reload) {
  const heads = p.heads
    .map((h) => `<li>${esc(h.label)}: ${h.commit ? `<code class="sha">${short(h.commit)}</code>` : '<span class="muted">sin la rama</span>'}</li>`)
    .join('');
  const options = p.options
    .map((o, i) => {
      const losses = o.losses.length
        ? o.losses
            .map(
              (l) => `
          <p class="note">Se pierden ${plural(l.total, 'commit')} en ${esc(l.label)}:</p>
          <ul class="history">${l.commits.map((c) => `<li><code class="sha">${short(c.sha)}</code> ${esc(c.subject)} <span class="muted">${esc(c.author)}</span></li>`).join('')}${l.total > l.commits.length ? `<li class="muted">y ${l.total - l.commits.length} más</li>` : ''}</ul>`,
            )
            .join('')
        : '<p class="muted">No se pierde ningún commit.</p>';
      return `
        <label class="option"><input type="radio" name="keep" value="${esc(o.keep)}" ${i === 0 ? 'checked' : ''}> ${esc(o.label)} (<code class="sha">${short(o.commit)}</code>)</label>
        <div class="option-detail">${losses}</div>`;
    })
    .join('');
  openModal(
    `<h2>Resolver la divergencia de ${esc(p.branch)}</h2>
    <p class="muted">La versión elegida pasa a estar en Minigit y en todas las plataformas. Si alguien cambia la rama mientras tanto, no se toca nada.</p>
    <ul>${heads}</ul>
    <form id="resolve-divergence">
      ${options}
      <label class="choice"><input type="checkbox" name="sure" required> Entiendo que los commits indicados se pierden</label>
      <div class="modal-actions">
        <button type="button" data-action="close">Cancelar</button>
        <button type="submit" class="danger">Resolver</button>
      </div>
    </form>`,
    {
      wide: true,
      onSubmit: async (data) => {
        const r = await api('POST', `${mirrorPath(m.name)}/resolve`, { branch: p.branch, keep: data.get('keep'), confirm: p.confirm });
        const failed = r.outcomes.filter((o) => o.result !== 'ok').map((o) => `${o.label}: ${o.detail}`);
        toast(failed.length === 0 ? 'Divergencia resuelta: todas las plataformas tienen la misma versión' : `No se pudo resolver del todo. ${failed.join(' · ')}`, failed.length > 0);
        await reload();
      },
    },
  );
}

// Borrar una rama o etiqueta en todas partes: dónde está y confirmación escribiendo su nombre.
function openDeleteRef(m, p, reload) {
  const what = p.kind === 'branch' ? 'la rama' : 'la etiqueta';
  const distinct = new Set(p.places.filter((x) => x.commit).map((x) => x.commit)).size > 1;
  openModal(
    `<h2>Borrar ${what} ${esc(p.name)}</h2>
    <p class="muted">Se borra en Minigit y en todas las plataformas. Si alguien la cambia mientras tanto, no se borra en ese sitio.</p>
    <ul>${p.places.map((x) => `<li>${esc(x.label)}: ${x.commit ? `<code class="sha">${short(x.commit)}</code>` : '<span class="muted">no está</span>'}</li>`).join('')}</ul>
    ${distinct ? '<p class="note">No está en el mismo commit en todas partes: se pierde lo que tenga cada sitio.</p>' : ''}
    <form>
      <label>Escribe <code>${esc(p.name)}</code> para confirmar <input name="typed" required autocomplete="off"></label>
      <div class="modal-actions">
        <button type="button" data-action="close">Cancelar</button>
        <button type="submit" class="danger">Borrar</button>
      </div>
    </form>`,
    {
      onSubmit: async (data) => {
        if (data.get('typed') !== p.name) throw new Error('El nombre no coincide.');
        const r = await api('POST', `${mirrorPath(m.name)}/delete-ref`, { kind: p.kind, name: p.name, confirm: p.confirm });
        toast(r.deleted ? `${r.name} borrada en todas partes` : r.note, !r.deleted);
        await reload();
      },
    },
  );
}
