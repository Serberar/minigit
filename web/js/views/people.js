// Personas con acceso a los repositorios de un espejo: invitar en todas las plataformas a la vez y ver,
// quitar o cancelar en cada una.
import { api, busy, esc, mirrorPath, toast } from '../core.js';

const PERMISSION = { read: 'Lectura', write: 'Escritura', admin: 'Administración' };

export async function peopleTab(m, body, reload) {
  const list = await api('GET', `${mirrorPath(m.name)}/collaborators`);
  const usable = list.platforms.filter((p) => !p.error);
  body.innerHTML = `
    <div class="repo-layout">
      <div class="col">
        ${list.platforms.map(platformCard).join('')}
      </div>
      <div class="col">
        <div class="card">
          <h3>Invitar a una persona</h3>
          ${
            usable.length
              ? `<p class="muted">En todas las plataformas a la vez. Escribe su usuario en la primera: se copia en las demás, y puedes cambiarlo donde sea distinto. Deja vacía una plataforma para no invitarla allí.</p>
                <form id="invite-form">
                  ${usable.map((p, i) => `<label>${esc(p.label)} <input name="login:${esc(p.platform)}" ${i === 0 ? 'data-first' : ''} placeholder="usuario" autocomplete="off" maxlength="100"></label>`).join('')}
                  <label>Permiso
                    <select name="permission">
                      <option value="write" selected>Escritura (puede hacer push)</option>
                      <option value="read">Lectura</option>
                      <option value="admin">Administración</option>
                    </select>
                  </label>
                  <div class="modal-actions"><button type="submit" class="primary">Invitar</button></div>
                </form>`
              : '<p class="note">Ninguna plataforma deja gestionar las personas (falta el token o no tiene permiso).</p>'
          }
        </div>
      </div>
    </div>`;

  const form = body.querySelector('#invite-form');
  if (form) {
    // El primer usuario se copia en las demás plataformas mientras no se escriba otro en ellas.
    const others = [...form.querySelectorAll('input[name^="login:"]:not([data-first])')];
    form.querySelector('[data-first]').addEventListener('input', (e) => {
      for (const o of others) if (!o.dataset.edited) o.value = e.target.value;
    });
    for (const o of others) o.addEventListener('input', () => (o.dataset.edited = '1'));
    form.onsubmit = (e) => {
      e.preventDefault();
      e.stopPropagation();
      const data = new FormData(form);
      const people = usable.map((p) => ({ platform: p.platform, login: String(data.get(`login:${p.platform}`) ?? '').trim() })).filter((p) => p.login);
      if (people.length === 0) return toast('Escribe el usuario en al menos una plataforma.', true);
      void busy(form.querySelector('[type=submit]'), async () => {
        const r = await api('POST', `${mirrorPath(m.name)}/collaborators`, { permission: data.get('permission'), people });
        const failed = r.filter((o) => o.result !== 'ok');
        toast(failed.length ? failed.map((o) => `${o.label}: ${o.detail}`).join(' · ') : r.map((o) => `${o.label}: ${o.detail}`).join(' · '), failed.length > 0);
        await reload();
      });
    };
  }

  body.onclick = (e) => {
    const btn = e.target.closest('[data-remove], [data-cancel]');
    if (!btn) return;
    e.stopPropagation();
    const remove = btn.dataset.remove !== undefined;
    const question = remove ? `¿Quitar el acceso de ${btn.dataset.login} en ${btn.dataset.label}?` : `¿Cancelar la invitación de ${btn.dataset.login} en ${btn.dataset.label}?`;
    if (!confirm(question)) return;
    void busy(btn, async () => {
      if (remove) await api('POST', `${mirrorPath(m.name)}/remove-collaborator`, { platform: btn.dataset.platform, login: btn.dataset.login });
      else await api('POST', `${mirrorPath(m.name)}/cancel-invitation`, { platform: btn.dataset.platform, id: btn.dataset.cancel });
      toast(remove ? 'Acceso quitado' : 'Invitación cancelada');
      await reload();
    });
  };
}

function platformCard(p) {
  const attrs = (login) => `data-platform="${esc(p.platform)}" data-label="${esc(p.label)}" data-login="${esc(login)}"`;
  const level = (x) => (x ? `<span class="badge neutral">${PERMISSION[x] ?? esc(x)}</span>` : '');
  return `
    <div class="card">
      <h3>${esc(p.label)}</h3>
      ${
        p.error
          ? `<p class="muted">${esc(p.error)}</p>`
          : `${p.members.length === 0 ? '<p class="muted">Nadie más tiene acceso directo.</p>' : ''}
            <ul class="people-list">
              ${p.members.map((x) => `<li><div class="grow"><strong>${esc(x.login)}</strong> ${x.name && x.name !== x.login ? `<span class="muted">${esc(x.name)}</span>` : ''} ${level(x.permission)}</div><button class="danger subtle small" data-remove ${attrs(x.login)}>Quitar</button></li>`).join('')}
              ${p.invitations.map((x) => `<li><div class="grow"><strong>${esc(x.login)}</strong> <span class="badge warn">Invitación pendiente</span> ${level(x.permission)}</div><button class="small" data-cancel="${esc(x.id)}" ${attrs(x.login)}>Cancelar</button></li>`).join('')}
            </ul>`
      }
    </div>`;
}
