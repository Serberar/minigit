// Explorador del repositorio de un espejo: código (carpetas, archivos y README), commits con sus cambios, y
// etiquetas. Todo se lee del repositorio de Minigit.
import { ago, api, bytes, esc, mirrorPath, plural, short, when } from '../core.js';
import { markdown } from '../markdown.js';

const base = (m) => `#/espejos/${encodeURIComponent(m.name)}`;
const q = (params) => {
  const s = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== '')).toString();
  return s ? `?${s}` : '';
};
const codeLink = (m, ref, path, file) => `${base(m)}/codigo${q({ ref, path, archivo: file ? '1' : '' })}`;
const downloadLink = (m, ref, path) => `${mirrorPath(m.name)}/raw${q({ ref, path })}`;
const STATUS = { A: ['Añadido', 'ok'], M: ['Modificado', 'neutral'], D: ['Borrado', 'err'], R: ['Renombrado', 'warn'], C: ['Copiado', 'neutral'], T: ['Cambio de tipo', 'neutral'] };

/* ---------- Selector de rama ---------- */

async function refPicker(m, current, onPick) {
  const refs = await api('GET', `${mirrorPath(m.name)}/refs`);
  const option = (r) => `<option value="${esc(r.name)}" ${r.name === current ? 'selected' : ''}>${esc(r.name)}</option>`;
  const known = [...refs.branches, ...refs.tags].some((r) => r.name === current);
  return {
    refs,
    html: `
      <label class="ref-picker"><span class="muted small">Rama o etiqueta</span>
        <select data-ref-picker>
          ${known ? '' : `<option value="${esc(current)}" selected>${esc(short(current) || current)}</option>`}
          <optgroup label="Ramas">${refs.branches.map(option).join('')}</optgroup>
          ${refs.tags.length ? `<optgroup label="Etiquetas">${refs.tags.map(option).join('')}</optgroup>` : ''}
        </select>
      </label>`,
    bind: (root) => {
      root.querySelector('[data-ref-picker]')?.addEventListener('change', (e) => onPick(e.target.value));
    },
  };
}

function emptyRepo(m) {
  return `<div class="card empty"><p>El repositorio de Minigit todavía está vacío. Haz tu primer push o la primera migración (pestaña Ramas).</p><a class="button" href="${base(m)}/ramas">Ir a Ramas</a></div>`;
}

/* ---------- Código ---------- */

export async function codeTab(m, body, _reload, { query }) {
  const path = query.get('path') ?? '';
  const isFile = query.get('archivo') === '1';
  const refs = await api('GET', `${mirrorPath(m.name)}/refs`);
  if (refs.branches.length === 0 && refs.tags.length === 0) return void (body.innerHTML = emptyRepo(m));
  const ref = query.get('ref') || refs.defaultBranch || refs.branches[0]?.name;
  const picker = await refPicker(m, ref, (next) => (location.hash = codeLink(m, next, path, isFile)));
  const crumbs = [`<a href="${codeLink(m, ref, '')}">${esc(m.name)}</a>`];
  const parts = path ? path.split('/') : [];
  parts.forEach((part, i) => {
    const sub = parts.slice(0, i + 1).join('/');
    const last = i === parts.length - 1;
    crumbs.push(last ? `<strong>${esc(part)}</strong>` : `<a href="${codeLink(m, ref, sub)}">${esc(part)}</a>`);
  });
  const head = `
    <div class="code-head">
      ${picker.html}
      <nav class="path-crumbs" aria-label="Ruta">${crumbs.join(' <span aria-hidden="true">/</span> ')}</nav>
      <a class="button" href="${base(m)}/commits${q({ ref, path })}">Historial${path ? ' de esta ruta' : ''}</a>
    </div>`;

  if (isFile) {
    const f = await api('GET', `${mirrorPath(m.name)}/file${q({ ref, path })}`);
    body.innerHTML = head + fileCard(m, f);
  } else {
    const t = await api('GET', `${mirrorPath(m.name)}/tree${q({ ref, path })}`);
    const parent = parts.slice(0, -1).join('/');
    body.innerHTML = `${head}
      <div class="card flush">
        <table class="files-table">
          <tbody>
            ${path ? `<tr><td colspan="2"><a href="${codeLink(m, ref, parent)}">..</a></td></tr>` : ''}
            ${t.entries
              .map((e) => {
                const icon = e.type === 'tree' ? '📁' : e.type === 'submodule' ? '📦' : e.type === 'symlink' ? '🔗' : '📄';
                const target = e.type === 'submodule' ? `<span>${esc(e.name)}</span> <span class="muted small">submódulo</span>` : `<a href="${codeLink(m, ref, e.path, e.type !== 'tree')}">${esc(e.name)}</a>`;
                return `<tr><td><span aria-hidden="true">${icon}</span> ${target}</td><td class="muted small num">${e.size === null ? '' : bytes(e.size)}</td></tr>`;
              })
              .join('')}
          </tbody>
        </table>
      </div>
      ${t.readme ? `<div class="card readme"><div class="readme-title muted small">${esc(t.readme.path)}</div><div class="markdown">${renderText(m, ref, t.readme)}</div></div>` : ''}`;
  }
  picker.bind(body);
}

function renderText(m, ref, f) {
  if (f.text === null) return '<p class="muted">Archivo binario.</p>';
  if (/\.(md|markdown)$/i.test(f.path)) {
    const dir = f.path.includes('/') ? f.path.slice(0, f.path.lastIndexOf('/')) : '';
    return markdown(f.text, {
      link: (url) => {
        const [target, anchor = ''] = url.split('#');
        if (!target) return `#${anchor}`;
        const resolved = new URL(target, `http://x/${dir ? `${dir}/` : ''}`).pathname.replace(/^\/+/, '').replace(/\/+$/, '');
        return codeLink(m, ref, decodeURIComponent(resolved), !url.endsWith('/'));
      },
    });
  }
  return `<pre class="code-block">${esc(f.text)}</pre>`;
}

function fileCard(m, f) {
  const download = `<a class="button" href="${downloadLink(m, f.ref, f.path)}" download>Descargar</a>`;
  const info = `<span class="muted small">${bytes(f.size)}</span>`;
  let content;
  if (f.lfs) {
    content = `<div class="empty"><p>Archivo de Git LFS de ${bytes(f.lfs.size)}. ${f.lfs.present ? 'Minigit lo tiene: se puede descargar.' : 'Minigit no tiene su contenido (no llegó con el push).'}</p></div>`;
  } else if (f.binary) {
    content = `<div class="empty"><p>Archivo binario: no se muestra.</p></div>`;
  } else if (/\.(md|markdown)$/i.test(f.path)) {
    content = `<div class="markdown">${renderText(m, f.ref, f)}</div>`;
  } else {
    const lines = f.text.split('\n');
    if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
    content = `<table class="code-lines"><tbody>${lines.map((l, i) => `<tr id="L${i + 1}"><td class="ln">${i + 1}</td><td><pre>${esc(l) || ' '}</pre></td></tr>`).join('')}</tbody></table>`;
  }
  return `
    <div class="card flush file-view">
      <div class="file-head"><strong>${esc(f.path.split('/').pop())}</strong> ${info} <span class="grow"></span>${download}</div>
      ${f.truncated ? `<p class="note pad">El archivo es muy grande: se muestra solo el principio. Descárgalo para verlo entero.</p>` : ''}
      ${content}
    </div>`;
}

/* ---------- Commits ---------- */

export async function commitsTab(m, body, _reload, { query, arg }) {
  if (arg) return commitDetail(m, body, arg);
  const refs = await api('GET', `${mirrorPath(m.name)}/refs`);
  if (refs.branches.length === 0 && refs.tags.length === 0) return void (body.innerHTML = emptyRepo(m));
  const ref = query.get('ref') || refs.defaultBranch || refs.branches[0]?.name;
  const path = query.get('path') ?? '';
  const picker = await refPicker(m, ref, (next) => (location.hash = `${base(m)}/commits${q({ ref: next, path })}`));
  let skip = 0;
  const page = async () => api('GET', `${mirrorPath(m.name)}/log${q({ ref, path, skip })}`);
  const first = await page();
  body.innerHTML = `
    <div class="code-head">
      ${picker.html}
      ${path ? `<span class="muted">Solo los commits que cambian <code>${esc(path)}</code> · <a href="${base(m)}/commits${q({ ref })}">ver todos</a></span>` : ''}
    </div>
    <div class="card flush"><ul class="commit-list" id="commit-list"></ul></div>
    <div class="actions spaced-top"><button id="more-commits" ${first.more ? '' : 'hidden'}>Ver más</button></div>`;
  const list = body.querySelector('#commit-list');
  const add = (r) => {
    list.insertAdjacentHTML('beforeend', r.commits.map((c) => commitRow(m, c)).join(''));
    if (r.commits.length === 0 && skip === 0) list.innerHTML = '<li class="muted pad">Sin commits.</li>';
    body.querySelector('#more-commits').hidden = !r.more;
  };
  add(first);
  body.querySelector('#more-commits').onclick = async (e) => {
    skip += first.commits.length;
    e.target.disabled = true;
    try {
      add(await page());
    } finally {
      e.target.disabled = false;
    }
  };
  picker.bind(body);
}

function commitRow(m, c) {
  return `
    <li>
      <div class="grow">
        <a href="${base(m)}/commits/${c.sha}" class="commit-subject">${esc(c.subject)}</a>
        <div class="muted small">${esc(c.author)} · ${ago(c.date)}</div>
      </div>
      <a href="${base(m)}/commits/${c.sha}"><code class="sha">${short(c.sha)}</code></a>
      <a class="button small" href="${codeLink(m, c.sha, '')}" title="Ver el código en este commit">Código</a>
    </li>`;
}

async function commitDetail(m, body, sha) {
  const c = await api('GET', `${mirrorPath(m.name)}/commit?sha=${encodeURIComponent(sha)}`);
  const [subject, ...rest] = c.message.split('\n');
  const description = rest.join('\n').trim();
  const additions = c.files.reduce((n, f) => n + (f.additions ?? 0), 0);
  const deletions = c.files.reduce((n, f) => n + (f.deletions ?? 0), 0);
  const patches = splitPatch(c.patch);
  body.innerHTML = `
    <p><a href="${base(m)}/commits">← Commits</a></p>
    <div class="card">
      <h3 class="commit-title">${esc(subject)}</h3>
      ${description ? `<pre class="commit-body">${esc(description)}</pre>` : ''}
      <dl class="facts">
        <dt>Autor</dt><dd>${esc(c.author)} <span class="muted">&lt;${esc(c.email)}&gt;</span> · ${esc(when(c.date))}</dd>
        ${c.committer !== c.author ? `<dt>Confirmado por</dt><dd>${esc(c.committer)} · ${esc(when(c.committedAt))}</dd>` : ''}
        <dt>Commit</dt><dd><code class="sha">${esc(c.sha)}</code></dd>
        <dt>${c.parents.length > 1 ? 'Padres' : 'Padre'}</dt><dd>${c.parents.length ? c.parents.map((p) => `<a href="${base(m)}/commits/${p}"><code class="sha">${short(p)}</code></a>`).join(' ') : '<span class="muted">ninguno (primer commit)</span>'}</dd>
      </dl>
      <div class="actions spaced-top"><a class="button" href="${codeLink(m, c.sha, '')}">Ver el código en este commit</a></div>
    </div>
    <p class="muted">${plural(c.files.length, 'archivo cambiado', 'archivos cambiados')} · <span class="add">+${additions}</span> <span class="del">−${deletions}</span>${c.parents.length > 1 ? ' · respecto al primer padre' : ''}</p>
    ${c.truncated ? '<p class="note">Las diferencias son muy grandes: se muestra solo una parte.</p>' : ''}
    ${c.files.map((f) => fileDiff(m, c, f, patches.get(f.path))).join('')}`;
}

// Separa las diferencias por archivo ("diff --git a/x b/y").
function splitPatch(patch) {
  const map = new Map();
  for (const chunk of patch.split(/^(?=diff --git )/m)) {
    const header = /^diff --git a\/(.+?) b\/(.+)$/m.exec(chunk);
    if (header) map.set(header[2], chunk);
  }
  return map;
}

function fileDiff(m, c, f, patch) {
  const [label, cls] = STATUS[f.status] ?? [f.status, 'neutral'];
  const lines = patch ? patch.split('\n').slice(patch.split('\n').findIndex((l) => l.startsWith('@@'))) : [];
  const body =
    f.additions === null
      ? '<p class="muted pad">Archivo binario.</p>'
      : !patch || lines[0] === undefined || !lines[0].startsWith('@@')
        ? '<p class="muted pad">Sin cambios de contenido que mostrar.</p>'
        : `<table class="diff"><tbody>${lines
            .filter((l, i) => l !== '' || i < lines.length - 1)
            .map((l) => {
              const kind = l.startsWith('@@') ? 'hunk' : l.startsWith('+') ? 'add' : l.startsWith('-') ? 'del' : l.startsWith('\\') ? 'meta' : '';
              return `<tr class="${kind}"><td><pre>${esc(l) || ' '}</pre></td></tr>`;
            })
            .join('')}</tbody></table>`;
  const big = lines.length > 400;
  return `
    <details class="card flush diff-file" ${big ? '' : 'open'}>
      <summary class="file-head">
        <span class="badge ${cls}">${label}</span>
        <strong>${esc(f.oldPath ? `${f.oldPath} → ${f.path}` : f.path)}</strong>
        <span class="muted small">${f.additions === null ? 'binario' : `<span class="add">+${f.additions}</span> <span class="del">−${f.deletions}</span>`}</span>
        <span class="grow"></span>
        ${f.status === 'D' ? '' : `<a class="button small" href="${codeLink(m, c.sha, f.path, true)}">Ver archivo</a>`}
      </summary>
      ${body}
    </details>`;
}

/* ---------- Etiquetas ---------- */

export async function tagsTab(m, body) {
  const refs = await api('GET', `${mirrorPath(m.name)}/refs`);
  body.innerHTML = refs.tags.length
    ? `<div class="card flush"><ul class="commit-list">${refs.tags
        .map(
          (t) => `
        <li>
          <div class="grow">
            <strong>${esc(t.name)}</strong> <span class="muted">${esc(t.subject)}</span>
            <div class="muted small">${esc(t.author)} · ${ago(t.date)}</div>
          </div>
          <a href="${base(m)}/commits/${t.commit}"><code class="sha">${short(t.commit)}</code></a>
          <a class="button small" href="${codeLink(m, t.name, '')}">Código</a>
          <a class="button small" href="${base(m)}/commits${q({ ref: t.name })}">Commits</a>
          <button class="danger subtle small" data-action="delete-tag-name" data-tag="${esc(t.name)}">Borrar</button>
        </li>`,
        )
        .join('')}</ul></div>`
    : '<div class="card empty"><p>Este repositorio no tiene etiquetas.</p></div>';
}
