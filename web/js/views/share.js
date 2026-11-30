// Compartir un espejo: la dirección pública del repositorio en cada plataforma, lista para copiar y pegar.
import { $, $$, api, esc, mirrorPath, openModal, toast } from '../core.js';

// Página web de un repositorio a partir de su dirección git (https, git@host:ruta o ssh://). null si es una
// ruta local o algo que no se reconoce.
export function webUrlOf(remote) {
  const scp = /^[\w.-]+@([^:/]+):(.+?)(?:\.git)?\/?$/.exec(remote);
  if (scp) return `https://${scp[1]}/${scp[2]}`;
  try {
    const u = new URL(remote);
    if (u.protocol !== 'https:' && u.protocol !== 'http:' && u.protocol !== 'ssh:') return null;
    return `https://${u.protocol === 'ssh:' ? u.hostname : u.host}${u.pathname.replace(/\/$/, '').replace(/\.git$/, '')}`;
  } catch {
    return null;
  }
}

const copy = (text, what = 'Copiado') => navigator.clipboard?.writeText(text).then(() => toast(what), () => toast('No se pudo copiar', true));

export async function shareMirror(m) {
  // La página y la visibilidad que da cada plataforma, si su API responde; si no, se deduce de la dirección.
  const settings = await api('GET', `${mirrorPath(m.name)}/settings`).catch(() => null);
  const rows = m.targets.map((t) => {
    const s = settings?.platforms.find((p) => p.platform === t.platform)?.settings ?? null;
    return { label: t.label, remote: t.remote, web: s?.webUrl || webUrlOf(t.remote), private: s ? s.private : null };
  });
  const all = rows.map((r) => `${r.label}: ${r.web ?? r.remote}`).join('\n');
  const privates = rows.filter((r) => r.private).length;
  openModal(
    `<h3>Compartir ${esc(m.name)}</h3>
    <p class="muted">La dirección del repositorio en cada plataforma, para mandarla a quien quieras.</p>
    ${privates ? `<p class="note">Es privado en ${privates === rows.length ? 'todas las plataformas' : 'alguna plataforma'}: solo podrá abrirlo quien tenga acceso. Puedes darlo en la pestaña <a href="#/espejos/${encodeURIComponent(m.name)}/personas" data-action="close">Personas</a>.</p>` : ''}
    <ul class="people-list share-list">
      ${rows
        .map(
          (r) => `<li><div class="grow">
            <strong>${esc(r.label)}</strong> ${r.private === null ? '' : r.private ? '<span class="badge neutral">Privado</span>' : '<span class="badge ok">Público</span>'}
            ${r.web ? `<p class="small"><a href="${esc(r.web)}" target="_blank" rel="noopener noreferrer">${esc(r.web)}</a></p>` : ''}
            <p class="muted small">Para clonar: <code>${esc(r.remote)}</code></p>
          </div>
          <div class="actions">
            ${r.web ? `<button class="small primary" data-copy="${esc(r.web)}">Copiar enlace</button>` : ''}
            <button class="small" data-copy="${esc(`git clone ${r.remote}`)}" data-what="Comando copiado">Copiar git clone</button>
          </div></li>`,
        )
        .join('')}
    </ul>
    <div class="modal-actions">
      <button type="button" data-action="close">Cerrar</button>
      ${rows.length > 1 ? `<button type="button" class="primary" data-copy="${esc(all)}" data-what="Enlaces copiados">Copiar todos los enlaces</button>` : ''}
    </div>`,
    { wide: true },
  );
  for (const b of $$('[data-copy]', $('#modal-body'))) b.onclick = () => void copy(b.dataset.copy, b.dataset.what);
}
