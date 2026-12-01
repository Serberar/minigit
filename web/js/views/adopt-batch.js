// Convertir muchos repositorios de una cuenta en espejos de una vez. Lo hace el servidor en segundo plano:
// aquí se elige qué y dónde, y se sigue el progreso (aunque se cierre la página y se vuelva luego).
import { api, esc, openModal, plural, toast } from '../core.js';

const STATE = {
  waiting: ['neutral', 'En cola'],
  running: ['warn', 'Convirtiendo…'],
  ok: ['ok', 'Hecho'],
  warn: ['warn', 'Con avisos'],
  error: ['err', 'Error'],
  skipped: ['neutral', 'Ya era espejo'],
  cancelled: ['neutral', 'Cancelado'],
};

export const loadBatch = () => api('GET', '/api/adopt-batch');

// dismissible: con un botón para cerrarla cuando ya ha terminado.
export function batchCard(b, { dismissible = false } = {}) {
  if (!b) return '';
  const counts = (s) => b.items.filter((i) => i.state === s).length;
  const head =
    b.status === 'running'
      ? `Convirtiendo ${b.finished} de ${b.total}…`
      : `${b.status === 'cancelled' ? 'Conversión cancelada' : 'Conversión terminada'}: ${[
          counts('ok') ? plural(counts('ok'), 'hecho', 'hechos') : '',
          counts('warn') ? `${counts('warn')} con avisos` : '',
          counts('error') ? plural(counts('error'), 'error', 'errores') : '',
          counts('skipped') ? `${counts('skipped')} ya eran espejo` : '',
          counts('cancelled') ? plural(counts('cancelled'), 'cancelado', 'cancelados') : '',
        ]
          .filter(Boolean)
          .join(', ')}`;
  return `
    <div class="card batch" id="batch">
      <div class="card-head">
        <div class="grow"><h3>${esc(head)}</h3><div class="muted small">De ${esc(b.label)} a ${b.targets.map(esc).join(', ')}</div></div>
        ${b.status === 'running' ? '<button class="danger subtle small" data-act="batch-cancel">Cancelar</button>' : dismissible ? '<button class="small subtle" data-act="batch-dismiss" aria-label="Cerrar">Cerrar</button>' : ''}
      </div>
      <progress class="meter" max="${b.total}" value="${b.finished}" aria-label="${b.finished} de ${b.total}"></progress>
      <details ${b.status === 'running' || counts('error') || counts('warn') ? 'open' : ''}>
        <summary class="small">Ver cada repositorio</summary>
        <ul class="people-list">${b.items
          .map((i) => {
            const [cls, label] = STATE[i.state] ?? ['neutral', i.state];
            const link = ['ok', 'warn', 'skipped'].includes(i.state) ? `<a href="#/espejos/${encodeURIComponent(i.name)}">${esc(i.name)}</a>` : esc(i.name);
            return `<li><span class="grow"><strong>${esc(i.fullName)}</strong> → ${link}${i.detail ? `<br><span class="muted small">${esc(i.detail)}</span>` : ''}</span><span class="badge ${cls}">${label}</span></li>`;
          })
          .join('')}</ul>
      </details>
    </div>`;
}

// Ventana para elegir dónde replicar los repositorios marcados, y empezar.
export async function startBatch(platform, account, repos, suggestName, done) {
  const accounts = await api('GET', '/api/accounts');
  const others = accounts.filter((a) => a.platform !== platform);
  const usable = others.filter((a) => a.automate && !a.error);
  if (!usable.length) return toast('Ninguna otra plataforma tiene token: añade una en Cuentas.', true);
  openModal(
    `<h2>Convertir ${plural(repos.length, 'repositorio')} en espejos</h2>
    <p class="muted">Minigit creará (o reutilizará) cada repositorio en las plataformas que elijas y copiará en ellos todas sus ramas y etiquetas desde ${esc(account?.label ?? platform)}, uno tras otro y en segundo plano: puedes cerrar esta página y volver luego. Los originales no se tocan; los que ya son espejo se saltan.</p>
    <form>
      <fieldset class="choices"><legend>Replicar en</legend>
        ${others
          .map((a) => {
            const ok = a.automate && !a.error;
            return `
          <div class="auto-platform">
            <label class="choice"><input type="checkbox" name="to:${esc(a.platform)}" ${ok ? 'checked' : 'disabled'}> ${esc(a.label)}
              ${ok ? '' : '<span class="badge neutral">no disponible</span>'}</label>
            <input name="owner:${esc(a.platform)}" placeholder="Cuenta u organización (vacío: la del token)" autocomplete="off" ${ok ? '' : 'disabled'} aria-label="Cuenta en ${esc(a.label)}">
          </div>`;
          })
          .join('')}
      </fieldset>
      <fieldset class="choices"><legend>Visibilidad de los repositorios nuevos</legend>
        <label class="choice"><input type="radio" name="visibility" value="same" checked> La misma que en ${esc(account?.label ?? platform)}</label>
        <label class="choice"><input type="radio" name="visibility" value="private"> Todos privados</label>
      </fieldset>
      ${
        repos.some((r) => r.archived)
          ? `<label class="choice"><input type="checkbox" name="archived" checked> Los archivados (${repos.filter((r) => r.archived).length}), archivados también en las copias, para que queden igual</label>`
          : ''
      }
      <div class="modal-actions">
        <button type="button" data-action="close">Cancelar</button>
        <button type="submit" class="primary">Convertir ${repos.length}</button>
      </div>
    </form>`,
    {
      onSubmit: async (data) => {
        const targets = others.filter((a) => data.get(`to:${a.platform}`)).map((a) => ({ platform: a.platform, owner: String(data.get(`owner:${a.platform}`) ?? '').trim() }));
        if (targets.length === 0) throw new Error('Elige al menos otra plataforma.');
        const allPrivate = data.get('visibility') === 'private';
        await api('POST', `/api/accounts/${encodeURIComponent(platform)}/adopt-batch`, {
          targets,
          repos: repos.map((r) => ({ remote: r.remote, fullName: r.fullName, name: suggestName(r.name), private: allPrivate || r.private, description: r.description ?? '', archived: Boolean(data.get('archived')) && r.archived === true })),
        });
        toast(`Convirtiendo ${plural(repos.length, 'repositorio')} en segundo plano`);
        await done();
      },
    },
  );
}
