// Un proyecto de este equipo: a dónde va, cómo está en una frase (con el botón de lo que toca), sus cambios con
// lo que cambió en cada archivo, guardar y subir, y sus últimos commits. Solo con Minigit en local.
import { ago, api, busy, esc, openModal, plural, toast } from '../core.js';
import { connectProject } from './computer.js';
import { openDeleteRef } from './mirror.js';

const CODE = { M: 'Modificado', A: 'Añadido', D: 'Borrado', R: 'Renombrado', C: 'Copiado', '??': 'Nuevo', U: 'En conflicto', T: 'Tipo cambiado' };
const label = (code) => CODE[code] ?? CODE[code[0]] ?? code;
const badgeClass = (code) => (code === '??' || code.startsWith('A') ? 'ok' : code.startsWith('D') ? 'err' : 'neutral');

export async function projectPage({ query }, view) {
  const path = query.get('ruta') ?? '';
  const post = (action, extra = {}) => api('POST', `/api/local/project/${action}`, { path, ...extra });
  const findProject = async () => (await api('GET', '/api/local/projects')).projects.find((p) => p.path === path) ?? null;
  let [s, project, bl] = await Promise.all([post('status'), findProject(), post('branches')]);
  const name = path.split(/[\\/]/).filter(Boolean).pop() ?? path;
  // Archivos con sus diferencias abiertas (se mantienen al repintar).
  const open = new Map();

  // A dónde va el push de este proyecto.
  const destination = () => {
    if (!project) return '';
    if (project.mirror) return `<a class="badge ok" href="#/espejos/${encodeURIComponent(project.mirror)}">Va a Minigit: ${esc(project.mirror)}</a>`;
    const origin = project.remotes.find((r) => r.name === 'origin');
    if (!origin) return '<span class="badge neutral">Sin remoto: no se sube a ninguna parte</span>';
    const where = origin.platforms.length ? origin.platforms.map((x) => x.label).join(' / ') : 'un servidor desconocido';
    return `<span class="badge warn">Va directo a ${esc(where)}: no pasa por Minigit</span>
      <button class="small${project.suggestedMirror ? ' primary' : ''}" data-act="connect">Conectar a Minigit</button>`;
  };

  // Cómo está, en una frase, con el botón de lo que toca hacer.
  const summary = () => {
    const hasOrigin = Boolean(project?.remotes.some((r) => r.name === 'origin'));
    if (s.merging) {
      const pending = s.conflicts.length;
      return ['warn', pending ? `Estás juntando ramas: resuelve los choques de ${plural(pending, 'archivo')} (${s.conflicts.join(', ')}) en tu editor y después guarda.` : 'Choques resueltos: guarda para terminar de juntar.', '<button data-act="open-folder">Abrir carpeta</button> <button class="danger subtle" data-act="abort-merge">Dejarlo como estaba</button>'];
    }
    if (s.changes.length) return ['warn', `Tienes ${plural(s.changes.length, 'cambio')} sin guardar.`, '<button class="primary" data-act="focus-save">Guardar y subir</button>'];
    if (s.behind && s.ahead) return ['warn', `Hay ${plural(s.behind, 'commit nuevo', 'commits nuevos')} en el remoto y tienes ${plural(s.ahead, 'commit')} sin subir.`, '<button class="primary" data-act="sync">Traer y subir</button>'];
    if (s.behind) return ['warn', `Hay ${plural(s.behind, 'commit nuevo', 'commits nuevos')} en el remoto.`, '<button class="primary" data-act="pull">Traer cambios</button>'];
    if (s.ahead) return ['warn', `Tienes ${plural(s.ahead, 'commit')} sin subir.`, '<button class="primary" data-act="push">Subir</button>'];
    if (!s.upstream && hasOrigin && s.recent.length) return ['warn', 'Esta rama todavía no está en el remoto.', '<button class="primary" data-act="push">Subir</button>'];
    if (s.branch && bl.main && s.branch !== bl.main && s.recent.length) return ['ok', `Todo al día en ${s.branch}. ¿Has terminado?`, `<button data-act="merge">Juntar ${esc(s.branch)} en ${esc(bl.main)}</button>`];
    return ['ok', s.recent.length ? 'Todo al día: guardado y subido.' : 'Todavía no hay commits.', ''];
  };

  const diffBlock = (file) => {
    const d = open.get(file);
    if (!d) return '';
    if (d === 'loading') return '<div class="muted small pad">Mirando los cambios…</div>';
    if (d.error) return `<div class="note">${esc(d.error)}</div>`;
    if (d.binary) return '<div class="muted small pad">Archivo binario: no se pueden enseñar sus diferencias.</div>';
    if (!d.text) return '<div class="muted small pad">Sin diferencias de contenido (solo cambió el nombre o los permisos).</div>';
    const rows = d.text
      .split('\n')
      .map((l) => `<tr class="${l.startsWith('@@') ? 'hunk' : l.startsWith('+') ? 'add' : l.startsWith('-') ? 'del' : ''}"><td><pre>${esc(l)}</pre></td></tr>`)
      .join('');
    return `<div class="file-diff"><table class="diff"><tbody>${rows}</tbody></table>${d.truncated ? '<p class="muted small pad">… es muy largo: solo se enseña el principio.</p>' : ''}</div>`;
  };

  const paint = () => {
    const [tone, sentence, action] = summary();
    const unpushed = s.recent.filter((c) => !c.pushed).length;
    view.innerHTML = `
      <nav class="crumbs" aria-label="Ruta"><a href="#/equipo">Este equipo</a> <span aria-hidden="true">/</span> <span>${esc(name)}</span></nav>
      <div class="repo-head">
        <div>
          <h2>${esc(name)} <button class="branch-button" data-act="branches" title="Ramas: cambiar, crear, borrar"><code>${esc(s.branch ?? 'sin rama')}</code> ▾</button></h2>
          <div class="remote-badges">${destination()}</div>
          <p class="muted small path">${esc(path)}</p>
        </div>
        <div class="actions"><button data-act="open-folder">Abrir carpeta</button><button data-act="refresh">Actualizar</button></div>
      </div>
      ${s.offline ? '<p class="note">No se pudo consultar el remoto (¿sin conexión?): lo que ves es el último estado conocido.</p>' : ''}
      <div class="card state-line ${tone}">
        <span class="state-icon" aria-hidden="true">${tone === 'ok' ? '✓' : '●'}</span>
        <strong class="grow">${esc(sentence)}</strong>
        ${action}
      </div>
      <div class="repo-layout">
        <div class="col">
          <div class="card">
            <h3>Cambios sin guardar <span class="muted small">${s.changes.length}</span></h3>
            ${
              s.changes.length
                ? `<ul class="change-list">${s.changes
                    .map(
                      (c) => `
                  <li>
                    <div class="change-row">
                      <input type="checkbox" class="pick" name="pick" value="${esc(c.file)}" aria-label="Marcar ${esc(c.file)}">
                      <span class="badge ${badgeClass(c.code)}">${label(c.code)}</span>
                      <button class="link-button grow path" data-diff="${esc(c.file)}" aria-expanded="${open.has(c.file)}" title="Ver qué ha cambiado">${esc(c.from ? `${c.from} → ${c.file}` : c.file)}</button>
                      <button class="danger subtle small" data-discard="${esc(c.file)}">Descartar</button>
                    </div>
                    ${diffBlock(c.file)}
                  </li>`,
                    )
                    .join('')}</ul>
                  <form id="publish-form" class="spaced-top">
                    <label>¿Qué has cambiado? <small>el mensaje del commit</small><textarea name="message" rows="2" required maxlength="5000"></textarea></label>
                    <div class="modal-actions">
                      <button type="button" class="link-button" data-act="ignore" title="Los marcados no se subirán nunca desde este ordenador">Ignorar los marcados</button>
                      <button type="button" class="link-button danger-text" data-act="discard-all">Descartar todo</button>
                      <button type="submit" class="primary">Guardar y subir</button>
                    </div>
                  </form>`
                : '<p class="muted">Nada sin guardar: todo está en algún commit.</p>'
            }
          </div>
        </div>
        <div class="col">
          <div class="card">
            <h3>Historia <span class="muted small">${unpushed ? `${unpushed} sin subir` : ''}</span></h3>
            ${
              s.incoming.length || s.recent.length
                ? `<ul class="history-list">
                    ${s.incoming.map((x) => `<li><span class="badge warn">Por traer</span> <span>${esc(x)}</span></li>`).join('')}
                    ${s.recent
                      .map(
                        (c) => `<li>${c.pushed ? '' : '<span class="badge neutral">Sin subir</span> '}<span>${esc(c.subject)}</span>
                          <div class="muted small">${esc(c.author)} · ${ago(c.date)} · <code>${esc(c.sha.slice(0, 7))}</code></div></li>`,
                      )
                      .join('')}
                  </ul>`
                : '<p class="muted">Todavía no hay commits.</p>'
            }
          </div>
        </div>
      </div>`;
  };
  paint();

  const refresh = async () => {
    [s, project, bl] = await Promise.all([post('status'), findProject(), post('branches')]);
    for (const file of [...open.keys()]) if (!s.changes.some((c) => c.file === file)) open.delete(file);
    paint();
  };
  const run = (btn, work, done) =>
    busy(btn, async () => {
      s = await work();
      bl = await post('branches').catch(() => bl);
      for (const file of [...open.keys()]) if (!s.changes.some((c) => c.file === file)) open.delete(file);
      paint();
      if (done) toast(done);
    });

  const toggleDiff = async (file) => {
    if (open.has(file)) {
      open.delete(file);
      return paint();
    }
    open.set(file, 'loading');
    paint();
    try {
      open.set(file, await post('diff', { file }));
    } catch (err) {
      open.set(file, { error: err.message });
    }
    paint();
  };

  // ---- Ramas
  const after = async (status, done) => {
    s = status;
    [project, bl] = await Promise.all([findProject(), post('branches')]);
    open.clear();
    paint();
    if (done) toast(done);
  };

  const branchesMenu = () => {
    const rows = bl.branches
      .map(
        (b) => `<li>
          <span class="grow"><code>${esc(b.name)}</code>
            ${b.current ? '<span class="badge ok">Estás aquí</span>' : ''}
            ${b.name === bl.main ? '<span class="badge neutral">Principal</span>' : ''}
            ${b.remoteOnly ? '<span class="badge neutral">Solo en el remoto</span>' : ''}
            ${b.unique ? `<span class="badge warn" title="Commits que no están en ninguna otra rama">${plural(b.unique, 'commit')} solo suyo${b.unique === 1 ? '' : 's'}</span>` : ''}</span>
          ${b.current ? '' : `<button class="small" data-switch="${esc(b.name)}">${b.remoteOnly ? 'Bajar y cambiar' : 'Cambiar'}</button>`}
          ${b.current || b.remoteOnly ? '' : `<button class="danger subtle small" data-delete="${esc(b.name)}" title="Borrar la rama">Borrar</button>`}
        </li>`,
      )
      .join('');
    openModal(
      `<h3>Ramas de ${esc(name)}</h3>
      <ul class="people-list branch-list">${rows}</ul>
      <form id="new-branch">
        <h4>Nueva rama</h4>
        <label>Nombre <input name="name" required maxlength="100" autocomplete="off" spellcheck="false" placeholder="por ejemplo, nueva-portada"></label>
        <label>Sale de <select name="from">${bl.branches.filter((b) => !b.remoteOnly).map((b) => `<option ${b.current ? 'selected' : ''}>${esc(b.name)}</option>`).join('')}</select></label>
        <p class="muted small">Te cambia a ella${s.changes.length ? ' y tus cambios sin guardar vienen contigo' : ''}. Al subirla, llega a Minigit y a tus servicios.</p>
        <div class="modal-actions"><button type="button" data-action="close">Cerrar</button><button type="submit" class="primary">Crear rama</button></div>
      </form>`,
      {
        onSubmit: async (fd) => {
          const from = String(fd.get('from') ?? '');
          await after(await post('create-branch', { name: String(fd.get('name') ?? '').trim(), from: from === s.branch ? undefined : from }), 'Rama creada: ya estás en ella');
        },
      },
    );
    const modal = document.querySelector('#modal');
    modal.querySelector('.branch-list').onclick = (e) => {
      const sw = e.target.closest('[data-switch]');
      if (sw) return void switchTo(sw.dataset.switch);
      const del = e.target.closest('[data-delete]');
      if (del) return void deleteBranch(bl.branches.find((b) => b.name === del.dataset.delete));
    };
  };

  const switchTo = async (branch) => {
    if (!s.changes.length) {
      modalClose();
      return void after(await post('switch-branch', { branch }), `Ahora estás en ${branch}`).catch((err) => toast(err.message, true));
    }
    openModal(
      `<h3>Tienes ${plural(s.changes.length, 'cambio')} sin guardar en ${esc(s.branch ?? '')}</h3>
      <p class="muted">Antes de cambiar a <code>${esc(branch)}</code>, ¿qué hago con ellos?</p>
      <div class="modal-actions stacked">
        <button data-choice="save" class="primary">Guardarlos antes</button>
        <button data-choice="carry">Llevármelos a ${esc(branch)}</button>
        <button data-action="close">Cancelar</button>
      </div>`,
    );
    document.querySelector('#modal-body').onclick = (e) => {
      if (e.target.closest('[data-action="close"]')) return modalClose();
      const c = e.target.closest('[data-choice]');
      if (!c) return;
      if (c.dataset.choice === 'save') {
        modalClose();
        const box = view.querySelector('#publish-form textarea');
        box?.scrollIntoView({ block: 'center', behavior: 'smooth' });
        return void box?.focus();
      }
      void busy(c, async () => {
        await after(await post('switch-branch', { branch, carry: true }), `Ahora estás en ${branch}, con tus cambios`);
        modalClose();
      }).catch((err) => toast(err.message, true));
    };
  };

  const deleteBranch = async (b) => {
    if (b.unique) {
      const typed = prompt(`${b.name} tiene ${plural(b.unique, 'commit')} que no están en ninguna otra rama: se perderían. Escribe su nombre para borrarla.`);
      if (typed !== b.name) return;
    } else if (!confirm(`¿Borrar la rama ${b.name} de este ordenador? Todo lo suyo está en otras ramas.`)) return;
    try {
      bl = await post('delete-branch', { name: b.name, force: b.unique > 0 });
    } catch (err) {
      return toast(err.message, true);
    }
    modalClose();
    paint();
    toast(`Rama ${b.name} borrada de este ordenador`);
    // ¿También en Minigit y en tus servicios? (con la vista previa de lo que se perdería en cada sitio)
    if (project?.mirror && b.upstream && confirm(`¿Borrar ${b.name} también en Minigit y en tus servicios?`)) {
      const m = { name: project.mirror };
      const preview = await api('POST', `/api/mirrors/${encodeURIComponent(m.name)}/delete-preview`, { kind: 'branch', name: b.name }).catch((err) => toast(err.message, true));
      if (preview) openDeleteRef(m, preview, refresh);
    }
  };

  const mergeFlow = async () => {
    const preview = await post('merge-preview', { branch: s.branch });
    openModal(
      `<h3>Juntar ${esc(preview.branch)} en ${esc(preview.into)}</h3>
      ${preview.offline ? '<p class="note">No se pudo consultar el remoto: se junta con lo último que se sabe.</p>' : ''}
      ${
        preview.commits.length
          ? `<p>Se añaden a <code>${esc(preview.into)}</code> ${plural(preview.commits.length, 'commit')}:</p><ul class="history">${preview.commits.map((c) => `<li>${esc(c)}</li>`).join('')}</ul>`
          : `<p class="muted">${esc(preview.into)} ya tiene todo lo de ${esc(preview.branch)}: no hay nada que añadir.</p>`
      }
      <form><div class="modal-actions"><button type="button" data-action="close">Cancelar</button><button type="submit" class="primary" ${preview.commits.length ? '' : 'disabled'}>Juntar</button></div></form>`,
      {
        onSubmit: async () => {
          const r = await post('merge', { branch: preview.branch });
          if (!r.conflicts.length) return after(r.status, `Juntado en ${preview.into}: ahora súbelo`);
          setTimeout(() => conflictsDialog(preview, r.conflicts), 0);
        },
      },
    );
  };

  const conflictsDialog = (preview, files) => {
    openModal(
      `<h3>${esc(preview.branch)} y ${esc(preview.into)} chocan</h3>
      <p>Los dos cambiasteis las mismas líneas en ${plural(files.length, 'archivo')}:</p>
      <ul>${files.map((f) => `<li><code class="path">${esc(f)}</code></li>`).join('')}</ul>
      <p class="muted">No he tocado nada: todo sigue como estaba. Puedes resolverlo en tu editor (eliges qué se queda en cada choque y después guardas aquí), o dejarlo así.</p>
      <div class="modal-actions">
        <button data-action="close">Dejarlo como estaba</button>
        <button class="primary" data-choice="resolve">Resolver en mi editor</button>
      </div>`,
    );
    document.querySelector('#modal-body').onclick = (e) => {
      if (e.target.closest('[data-action="close"]')) return modalClose();
      const c = e.target.closest('[data-choice="resolve"]');
      if (!c) return;
      void busy(c, async () => {
        const r = await post('merge', { branch: preview.branch, keepConflicts: true });
        await after(r.status, 'Choques listos para resolver: ábrelos en tu editor');
        modalClose();
        await api('POST', '/api/local/open-folder', { path }).catch(() => undefined);
      }).catch((err) => toast(err.message, true));
    };
  };

  const modalClose = () => {
    const m = document.querySelector('#modal');
    if (m.open) m.close();
  };

  view.onclick = (e) => {
    const diff = e.target.closest('[data-diff]');
    if (diff) return void toggleDiff(diff.dataset.diff);
    const discard = e.target.closest('[data-discard]');
    if (discard) {
      if (!confirm(`¿Descartar los cambios de ${discard.dataset.discard}? No se pueden recuperar.`)) return;
      return void run(discard, () => post('discard', { file: discard.dataset.discard }), 'Cambios descartados');
    }
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    switch (btn.dataset.act) {
      case 'open-folder':
        return void busy(btn, () => api('POST', '/api/local/open-folder', { path }));
      case 'refresh':
        return void busy(btn, refresh);
      case 'connect':
        return void connectProject(project, refresh).catch((err) => toast(err.message, true));
      case 'focus-save': {
        const box = view.querySelector('#publish-form textarea');
        box?.scrollIntoView({ block: 'center', behavior: 'smooth' });
        return void box?.focus();
      }
      case 'branches':
        return void branchesMenu();
      case 'merge':
        return void busy(btn, mergeFlow).catch((err) => toast(err.message, true));
      case 'abort-merge':
        if (!confirm('¿Dejar la unión como estaba? Se pierde lo que hayas resuelto de los choques.')) return;
        return void run(btn, () => post('abort-merge'), 'Unión cancelada: todo como estaba');
      case 'pull':
        return void run(btn, () => post('pull'), 'Cambios traídos');
      case 'push':
        return void run(btn, () => post('publish', { message: '' }), 'Subido');
      case 'sync':
        return void run(
          btn,
          async () => {
            await post('pull');
            return post('publish', { message: '' });
          },
          'Traído y subido',
        );
      case 'discard-all':
        if (!confirm('¿Descartar todos los cambios sin guardar? No se pueden recuperar.')) return;
        return void run(btn, () => post('discard'), 'Todos los cambios descartados');
      case 'ignore': {
        const files = [...view.querySelectorAll('input[name="pick"]:checked')].map((i) => i.value);
        if (!files.length) return toast('Marca los archivos que no quieres subir nunca desde este ordenador.', true);
        return void run(btn, () => post('ignore', { files }), `${plural(files.length, 'archivo')} ignorado${files.length === 1 ? '' : 's'} en este equipo`);
      }
    }
  };
  view.onsubmit = (e) => {
    if (e.target.id !== 'publish-form') return;
    e.preventDefault();
    const message = String(new FormData(e.target).get('message') ?? '');
    void run(e.target.querySelector('[type=submit]'), () => post('publish', { message }), 'Guardado y subido');
  };
}
