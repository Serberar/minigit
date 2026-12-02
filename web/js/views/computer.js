// Este equipo (solo con Minigit en local): los proyectos git del ordenador y a qué apuntan.
import { ago, api, busy, esc, openModal, toast } from '../core.js';
import { linkFolder } from './folders.js';

const state = { query: '' };

export async function computerPage(_params, view) {
  let data = await api('GET', '/api/local/projects');

  const paint = () => {
    const scanning = data.status === 'scanning';
    const q = state.query.trim().toLowerCase();
    const shown = data.projects.filter((p) => !q || p.name.toLowerCase().includes(q) || p.path.toLowerCase().includes(q));
    const groups = [
      ['Con Minigit', 'Proyectos que ya hacen push a un espejo de Minigit.', shown.filter((p) => p.mirror)],
      ['Sin Minigit', 'Proyectos de una plataforma conocida que todavía no pasan por Minigit.', shown.filter((p) => !p.mirror && p.remotes.some((r) => r.platforms.length))],
      ['Otros', 'Sin remoto, o con remotos de plataformas que Minigit no conoce.', shown.filter((p) => !p.mirror && !p.remotes.some((r) => r.platforms.length))],
    ];
    view.innerHTML = `
      <div class="intro">
        <div><h2>Este equipo</h2><p>Los proyectos git de este ordenador y a qué apunta cada uno. Se busca en: ${data.roots.map((r) => `<code>${esc(r)}</code>`).join(' ')}</p></div>
        <div class="actions"><button data-act="link-folder" title="Una carpeta de este ordenador (con o sin git) que quieres que vaya a un proyecto de Minigit">Conectar una carpeta</button><button class="primary" id="scan" ${scanning ? 'disabled' : ''}>${scanning ? 'Buscando…' : data.status === 'idle' ? 'Buscar proyectos' : 'Buscar de nuevo'}</button></div>
      </div>
      ${
        scanning
          ? `<div class="card"><p><strong>Buscando…</strong> ${data.scanned.toLocaleString('es-ES')} carpetas revisadas, ${data.found} proyectos encontrados.</p><p class="muted small path">${esc(data.current)}</p></div>`
          : data.status === 'failed'
            ? `<div class="result err">${esc(data.error)}</div>`
            : data.status === 'idle'
              ? '<div class="card empty"><p>Todavía no se ha buscado. La búsqueda recorre las carpetas de arriba (sin entrar en las del sistema ni en node_modules) y puede tardar unos minutos.</p></div>'
              : `<p class="muted">${data.projects.length} proyectos encontrados ${ago(data.finishedAt)}.</p>
                <div class="toolbar"><input id="project-search" type="search" placeholder="Buscar proyecto… (/)" aria-label="Buscar proyecto" value="${esc(state.query)}"></div>
                ${groups
                  .filter(([, , list]) => list.length)
                  .map(
                    ([title, help, list]) => `
                  <h3 class="group-title">${title} <span class="muted small">${list.length}</span></h3>
                  <p class="muted small">${help}</p>
                  <div class="card flush spaced-bottom"><ul class="commit-list">${list.map(projectRow).join('')}</ul></div>`,
                  )
                  .join('')}`
      }`;
  };
  // Sigue el progreso mientras se busca: cada pregunta espera en el servidor a que la búsqueda acabe (como mucho
  // 2 s), y en cuanto responde se vuelve a preguntar. No depende de temporizadores, que el navegador puede dejar
  // en pausa (y la página se quedaría en "Buscando…"). Un fallo pasajero no lo para; salir de la página, sí.
  let following = false;
  let stopped = false;
  // Sube al empezar una búsqueda nueva: lo que responda una pregunta hecha antes ya no vale.
  let epoch = 0;
  const follow = async () => {
    if (following) return;
    following = true;
    try {
      while (!stopped && view.isConnected && data.status === 'scanning') {
        const asked = epoch;
        try {
          const next = await api('GET', '/api/local/projects?espera=2000');
          if (!next || !Array.isArray(next.projects)) throw new Error('respuesta inesperada');
          if (asked === epoch && !stopped) {
            data = next;
            if (view.isConnected) paint();
          }
        } catch (err) {
          // Sin sesión no tiene sentido seguir: al volver a entrar, la página se pinta de nuevo.
          if (err.status === 401) return;
          console.warn('Este equipo: no se pudo consultar la búsqueda; se reintenta.', err);
          await new Promise((r) => setTimeout(r, 1000));
        }
      }
    } finally {
      following = false;
    }
  };
  paint();
  void follow();

  view.onclick = (e) => {
    const opener = e.target.closest('[data-open-folder]');
    if (opener) return void busy(opener, () => api('POST', '/api/local/open-folder', { path: opener.dataset.openFolder }));
    if (e.target.closest('[data-act="link-folder"]')) {
      return void api('GET', '/api/mirrors')
        .then((mirrors) =>
          linkFolder(mirrors, async () => {
            data = await api('GET', '/api/local/projects');
            paint();
          }),
        )
        .catch((err) => toast(err.message, true));
    }
    const connect = e.target.closest('[data-connect]');
    if (connect) return void connectProject(data.projects.find((p) => p.path === connect.dataset.connect), async () => {
      data = await api('GET', '/api/local/projects');
      paint();
    });
    const btn = e.target.closest('#scan');
    if (!btn) return;
    void busy(btn, async () => {
      epoch++;
      data = await api('POST', '/api/local/scan');
      paint();
      void follow();
    });
  };
  view.oninput = (e) => {
    if (e.target.id !== 'project-search') return;
    state.query = e.target.value;
    const pos = e.target.selectionStart;
    paint();
    const input = view.querySelector('#project-search');
    input.focus();
    input.setSelectionRange(pos, pos);
  };
  return () => {
    stopped = true;
  };
}

function projectRow(p) {
  const remotes = p.remotes
    .map((r) =>
      r.mirror
        ? `<a class="badge ok" href="#/espejos/${encodeURIComponent(r.mirror)}">${esc(r.name)} → Minigit: ${esc(r.mirror)}</a>`
        : `<span class="badge neutral" title="${esc(r.url)}">${esc(r.name)} → ${r.platforms.length ? esc(r.platforms.map((x) => x.label).join(' / ')) : 'desconocido'}</span>`,
    )
    .join(' ');
  return `
    <li>
      <div class="grow">
        <a class="commit-subject" href="#/equipo/proyecto?ruta=${encodeURIComponent(p.path)}">${esc(p.name)}</a> ${p.branch ? `<code>${esc(p.branch)}</code>` : ''}
        <div class="muted small path">${esc(p.path)}</div>
        <div class="remote-badges">${remotes || '<span class="muted small">Sin remotos</span>'}</div>
      </div>
      <button class="small" data-open-folder="${esc(p.path)}">Abrir carpeta</button>
      ${p.mirror ? '' : `<button class="small${p.suggestedMirror ? ' primary' : ''}" data-connect="${esc(p.path)}">Conectar a Minigit</button>`}
    </li>`;
}

export async function connectProject(p, done) {
  if (!p) return;
  const mirrors = await api('GET', '/api/mirrors');
  if (!mirrors.length) return toast('Primero crea un espejo (o convierte el repositorio en uno desde Cuentas).', true);
  openModal(
    `<h2>Conectar ${esc(p.name)} a Minigit</h2>
    <p class="muted path">${esc(p.path)}</p>
    ${p.suggestedMirror ? `<p class="note">Su repositorio ya forma parte del espejo <strong>${esc(p.suggestedMirror)}</strong>.</p>` : ''}
    <form>
      <label>Espejo
        <select name="mirror">${mirrors.map((m) => `<option value="${esc(m.name)}" ${m.name === p.suggestedMirror ? 'selected' : ''}>${esc(m.name)}</option>`).join('')}</select></label>
      <fieldset class="choices"><legend>Cómo</legend>
        <label class="choice"><input type="radio" name="mode" value="origin" checked> <span>Minigit pasa a ser <code>origin</code> (el anterior se guarda como <code>plataforma</code>)</span></label>
        <label class="choice"><input type="radio" name="mode" value="add"> <span>Añadir un remoto <code>minigit</code> sin cambiar los demás</span></label>
      </fieldset>
      <div class="modal-actions">
        <button type="button" data-action="close">Cancelar</button>
        <button type="submit" class="primary">Conectar</button>
      </div>
    </form>`,
    {
      onSubmit: async (data) => {
        await api('POST', '/api/local/connect', { path: p.path, mirror: data.get('mirror'), mode: data.get('mode') });
        toast(data.get('mode') === 'origin' ? 'Conectado: git push ya va a Minigit' : 'Remoto minigit añadido: usa git push minigit');
        await done();
      },
    },
  );
}
