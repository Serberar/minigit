// Este equipo (solo con Minigit en local): los proyectos git del ordenador y a qué apuntan.
import { ago, api, busy, esc } from '../core.js';

const state = { query: '' };

export async function computerPage(_params, view) {
  let data = await api('GET', '/api/local/projects');
  let timer = null;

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
        <button class="primary" id="scan" ${scanning ? 'disabled' : ''}>${scanning ? 'Buscando…' : data.status === 'idle' ? 'Buscar proyectos' : 'Buscar de nuevo'}</button>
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
  const poll = async () => {
    data = await api('GET', '/api/local/projects');
    paint();
    if (data.status === 'scanning') timer = setTimeout(() => void poll().catch(() => undefined), 1000);
  };
  paint();
  if (data.status === 'scanning') void poll();

  view.onclick = (e) => {
    const btn = e.target.closest('#scan');
    if (!btn) return;
    void busy(btn, async () => {
      data = await api('POST', '/api/local/scan');
      paint();
      void poll();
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
  return () => clearTimeout(timer);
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
        <strong>${esc(p.name)}</strong> ${p.branch ? `<code>${esc(p.branch)}</code>` : ''}
        <div class="muted small path">${esc(p.path)}</div>
        <div class="remote-badges">${remotes || '<span class="muted small">Sin remotos</span>'}</div>
      </div>
      ${p.userEmail ? `<span class="muted small" title="Identidad de git en esta carpeta">${esc(p.userEmail)}</span>` : ''}
    </li>`;
}
