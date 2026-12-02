// Utilidades comunes de la interfaz: API, avisos, ventanas modales, formato y estados.
// La interfaz solo habla con la API HTTP de Minigit y no conoce ninguna plataforma: sus nombres llegan de la API.

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

export const short = (sha) => (sha ? String(sha).slice(0, 7) : '');
export const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function bytes(n) {
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toLocaleString('es-ES', { maximumFractionDigits: v < 10 ? 1 : 0 })} ${units[i]}`;
}

export function when(iso) {
  return iso ? new Date(iso).toLocaleString('es-ES') : '';
}

// "hace 5 min", "ayer"... con la fecha completa como título.
export function ago(iso) {
  if (!iso) return '';
  const s = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
  const text =
    s < 45 ? 'ahora mismo'
    : s < 3600 ? `hace ${Math.max(1, Math.round(s / 60))} min`
    : s < 86_400 ? `hace ${Math.round(s / 3600)} h`
    : s < 172_800 ? 'ayer'
    : s < 2_592_000 ? `hace ${Math.round(s / 86_400)} días`
    : new Date(iso).toLocaleDateString('es-ES');
  return `<time datetime="${esc(iso)}" title="${esc(when(iso))}">${text}</time>`;
}

/* ---------- API ---------- */

let onUnauthorized = () => undefined;
export function whenUnauthorized(fn) {
  onUnauthorized = fn;
}

export async function api(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && !url.startsWith('/api/session')) {
    onUnauthorized();
    throw Object.assign(new Error('Inicia sesión con el token de acceso.'), { status: 401 });
  }
  if (!res.ok) throw Object.assign(new Error(data.error || `Error ${res.status}`), { status: res.status });
  return data;
}

export const mirrorPath = (name) => `/api/mirrors/${encodeURIComponent(name)}`;

let infoPromise = null;
// Versión de Minigit y si se ejecuta en este equipo (lo que activa "Este equipo").
export function serverInfo() {
  infoPromise ??= api('GET', '/api/info').catch((err) => {
    infoPromise = null;
    throw err;
  });
  return infoPromise;
}

// Abre una página web en el navegador de siempre (en la app de escritorio, no en su ventana: ahí no tienes tus
// sesiones iniciadas).
export async function openLink(url) {
  if ((await serverInfo()).desktop) await api('POST', '/api/desktop/open-link', { url });
  else window.open(url, '_blank', 'noopener');
}

/* ---------- Avisos ---------- */

let toastTimer;
export function toast(msg, isError = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = 'show' + (isError ? ' err' : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.className = ''), isError ? 7000 : 3500);
}

// Deshabilita el botón mientras corre la acción y muestra los errores en un aviso.
export async function busy(btn, fn) {
  const old = btn?.textContent;
  if (btn) {
    btn.disabled = true;
    btn.textContent = 'Un momento…';
  }
  try {
    return await fn();
  } catch (err) {
    toast(err.message, true);
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = old;
    }
  }
}

/* ---------- Ventana modal ---------- */

// Abre una ventana con un formulario. `onSubmit(data, form)` hace el trabajo; si termina sin error, se cierra.
// Los botones con data-action="close" la cierran.
// onClose: se llama al cerrarse (con lo que sea: guardar, cancelar o Esc).
export function openModal(html, { onSubmit, onInput, onClose, wide = false } = {}) {
  const modal = $('#modal');
  const body = $('#modal-body');
  body.innerHTML = html;
  modal.classList.toggle('wide', wide);
  const form = $('form', body);
  if (form) {
    form.onsubmit = (e) => {
      e.preventDefault();
      busy($('[type=submit]', form), async () => {
        await onSubmit?.(new FormData(form), form);
        if (modal.open && body.contains(form)) modal.close();
      });
    };
    if (onInput) form.oninput = form.onchange = (e) => onInput(e, form);
  }
  body.onclick = (e) => {
    if (e.target.closest('[data-action="close"]')) modal.close();
  };
  if (onClose) modal.addEventListener('close', () => onClose(), { once: true });
  modal.showModal();
  $('input:not([type=hidden]):not([disabled]), select, textarea, button.primary', body)?.focus();
}

export function closeModal() {
  const modal = $('#modal');
  if (modal.open) modal.close();
}

/* ---------- Estados ---------- */

export const STATUS = {
  in_sync: { label: 'Sincronizado', cls: 'ok' },
  pending: { label: 'Pendiente', cls: 'warn' },
  diverged: { label: 'Divergencia', cls: 'err' },
  new: { label: 'Sin cambios', cls: 'neutral' },
};
export const RESULT = { ok: 'ok', rejected: 'rechazado', failed: 'falló' };
export const RESULT_CLS = { ok: 'ok', rejected: 'err', failed: 'warn' };
export const KIND = { push: 'Push', retry: 'Reintento', migration: 'Primera migración', resolution: 'Resolución' };
const SEVERITY = { diverged: 3, pending: 2, in_sync: 1, new: 0 };

export function badge(status, label) {
  const s = STATUS[status] ?? STATUS.new;
  return `<span class="badge ${s.cls}">${esc(label ?? s.label)}</span>`;
}

export const outdatedBadge = '<span class="badge warn">Sin replicar</span>';

// El peor estado de sus ramas; una rama con commits sin replicar cuenta como pendiente.
export function overallStatus(mirror) {
  const worst = mirror.branches.reduce((w, b) => (SEVERITY[b.status] > SEVERITY[w] ? b.status : w), 'new');
  return SEVERITY[worst] < SEVERITY.pending && mirror.branches.some((b) => b.outdated) ? 'pending' : worst;
}

export function outcomeList(outcomes) {
  return `<ul class="outcomes">${outcomes
    .map(
      (o) => `
      <li>
        <span class="platform">${esc(o.label)}</span>
        <span class="badge ${RESULT_CLS[o.result]}">${RESULT[o.result]}</span>
        ${o.result === 'ok' ? '' : `<span class="detail">${esc(o.detail)}</span>`}
      </li>`,
    )
    .join('')}</ul>`;
}

// Si en una respuesta con resultados por plataforma falló alguno (las notas solo informan).
export function anyFailed(r) {
  return [...(r.outcomes ?? []), ...(r.branches ?? []).flatMap((x) => x.outcomes ?? []), ...(r.migration?.branches ?? []).flatMap((x) => x.outcomes ?? [])].some((o) => o.result !== 'ok');
}

// Resumen de lo que falló en una respuesta con resultados por plataforma.
export function failures(r) {
  const failed = [...(r.outcomes ?? []), ...(r.branches ?? []).flatMap((x) => x.outcomes ?? [])].filter(
    (o) => o.result !== 'ok',
  );
  return [...(r.notes ?? []), ...failed.map((o) => `${o.label}: ${o.detail}`)].join(' · ');
}

export function emptyState(text, action = '') {
  return `<div class="card empty"><p>${text}</p>${action}</div>`;
}

export function errorBox(err) {
  return `<div class="result err" role="alert">${esc(err.message ?? err)}</div>`;
}

// Lo que le falta al token de una cuenta: qué permiso, para qué y dónde se arregla en su servicio. feature:
// solo los que necesita esa función (por ejemplo 'delete'); sin ella, los que necesita todo.
export function permissionsNote(label, permissions, feature = null) {
  const list = (permissions?.missing ?? []).filter((m) => m.feature === feature);
  if (!list.length) return '';
  const names = list.map((m) => `<code>${esc(m.name)}</code>`).join(list.length === 2 ? ' y ' : ', ');
  const what = list.length === 1 ? `le falta el permiso ${names}` : `le faltan los permisos ${names}`;
  return `<div class="note perm-note"><p><strong>A tu token de ${esc(label)} ${what}.</strong> ${list.map((m) => esc(m.why)).join(' ')}</p><p class="small">${esc(permissions.howToFix)}</p></div>`;
}
