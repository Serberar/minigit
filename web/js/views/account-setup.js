// Añadir una cuenta, cambiar su token o quitarla (solo en la app de escritorio). Cada servicio dice cómo se crea
// su token: la página (que se abre en el navegador de siempre, donde ya tienes la sesión iniciada) y los pasos.
// Los tokens nunca vuelven del servidor: un campo de token vacío deja el que había.
import { $, api, esc, openModal, serverInfo, toast } from '../core.js';

const PROTECTION = {
  dpapi: 'cifradas con la protección de datos de Windows, que solo tu usuario puede descifrar',
  keychain: 'cifradas, con la clave en el Llavero',
  'secret-service': 'cifradas, con la clave en el llavero del escritorio',
  file: 'cifradas, pero con la clave en un archivo de la carpeta de datos: este sistema no ofrece un llavero',
};

// null si las cuentas no se configuran desde aquí (Minigit en un servidor).
export async function loadSetup() {
  if (!(await serverInfo()).desktop) return null;
  return api('GET', '/api/setup/accounts');
}

export function setupNote(setup) {
  const where = setup.protection ? `Tus tokens se guardan en este equipo, ${PROTECTION[setup.protection] ?? esc(setup.protection)}.` : 'Tus tokens se guardarán cifrados en este equipo.';
  return `<p class="muted small">${where}</p>
    ${
      setup.problem
        ? `<div class="note"><p>${esc(setup.problem)}</p><p class="small">Si tus cuentas siguen guardadas, cierra y vuelve a abrir Minigit para reintentarlo. Si no, empieza de nuevo y vuelve a añadirlas.</p><button class="danger subtle small" data-act="reset-accounts">Empezar de nuevo</button></div>`
        : ''
    }`;
}

// La cuenta guardada de un conector (o la principal de su servicio, si aún no tiene nada guardado).
export function savedAccount(setup, connector) {
  return setup.accounts.find((a) => a.connector === connector) ?? null;
}

const hostFrom = (url, fallback) => {
  try {
    return url ? new URL(url).host : fallback;
  } catch {
    return fallback;
  }
};

// Ventana para añadir una cuenta de un servicio (existing null) o cambiar el token de una que ya existe.
// needsName: ya hay una cuenta de ese servicio, así que la nueva necesita un nombre que la distinga.
export function accountForm(family, existing, needsName, done) {
  const fields = family.fields.filter((f) => f.kind !== 'url');
  const urlField = family.fields.find((f) => f.kind === 'url');
  const currentUrl = existing?.values[urlField?.key ?? ''] ?? '';
  const tokenPage = () => family.tokenPage.replace('{host}', hostFrom($('#modal form [name="f:URL"]')?.value.trim(), family.defaultHost));
  const label = existing ? existing.connector : family.label;
  openModal(
    `<h3>${existing ? `Cambiar el token de ${esc(label)}` : `Añadir una cuenta de ${esc(family.label)}`}</h3>
    <form>
      <ol class="token-steps">
        <li>
          <strong>Crea un token en ${esc(family.label)}</strong>
          <p><button type="button" class="small" data-action="token-page">Abrir la página del token ↗</button> <span class="muted small">se abre <span id="token-host"></span> en tu navegador</span></p>
          <ul class="small">${family.tokenSteps.map((s) => `<li>${esc(s)}</li>`).join('')}</ul>
        </li>
        <li>
          <strong>Pégalo aquí</strong>
          ${fields
            .map((f) => {
              const set = existing?.secretsSet.includes(f.key);
              const value = f.kind === 'secret' ? '' : (existing?.values[f.key] ?? '');
              const hint = f.kind === 'secret' && set ? 'ya hay uno guardado: déjalo vacío para no cambiarlo' : f.help;
              return `<label>${esc(f.label)} ${hint ? `<small>${esc(hint)}</small>` : ''}
                <input name="f:${esc(f.key)}" type="${f.kind === 'secret' ? 'password' : 'text'}" value="${esc(value)}" placeholder="${esc(f.placeholder)}"
                  autocomplete="off" spellcheck="false" ${f.required && !(f.kind === 'secret' && set) && !value ? 'required' : ''}></label>`;
            })
            .join('')}
          ${
            needsName
              ? `<label>Nombre de esta cuenta <small>ya tienes una cuenta de ${esc(family.label)}: ponle un nombre para distinguirlas, por ejemplo "trabajo"</small>
                  <input name="account" required maxlength="20" pattern="[A-Za-z0-9]+" autocomplete="off"></label>`
              : ''
          }
        </li>
      </ol>
      ${
        urlField
          ? `<details ${currentUrl ? 'open' : ''}><summary class="small">Otro servidor (de empresa)</summary>
              <label>${esc(urlField.label)} <small>${esc(urlField.help)}</small>
                <input name="f:${esc(urlField.key)}" type="url" value="${esc(currentUrl)}" placeholder="${esc(urlField.placeholder)}" autocomplete="off" spellcheck="false"></label>
            </details>`
          : ''
      }
      <div class="modal-actions"><button type="button" data-action="close">Cancelar</button><button type="submit" class="primary">Guardar y comprobar</button></div>
    </form>`,
    {
      onInput: () => showHost(),
      onSubmit: async (fd) => {
        const values = {};
        for (const f of family.fields) {
          const v = String(fd.get(`f:${f.key}`) ?? '').trim();
          // Un token vacío no se toca; los demás campos vacíos se quitan.
          if (f.kind === 'secret' && !v) continue;
          values[f.key] = v;
        }
        const r = await api('POST', '/api/setup/accounts', { family: family.id, account: existing ? (existing.account ?? '') : String(fd.get('account') ?? ''), values });
        toast(r.check.message, !r.check.ok);
        await done();
      },
    },
  );
  // La dirección completa queda en el botón (para quien la quiera ver); en la ventana solo el servidor.
  const showHost = () => {
    const url = tokenPage();
    $('#token-host').textContent = hostFrom(url, family.defaultHost);
    $('#modal [data-action="token-page"]').title = url;
  };
  showHost();
  // La página del token se abre en tu navegador de siempre (en el de la app no tienes la sesión iniciada).
  $('#modal [data-action="token-page"]').onclick = () =>
    void openLink(tokenPage()).catch((err) => toast(err.message, true));
}

async function openLink(url) {
  if ((await serverInfo()).desktop) {
    await api('POST', '/api/desktop/open-link', { url });
    toast('Abierto en tu navegador');
  } else {
    window.open(url, '_blank', 'noopener');
  }
}

export async function resetAccounts(done) {
  if (!confirm('¿Borrar todas las cuentas guardadas en este equipo? Tendrás que volver a añadirlas.')) return;
  await api('POST', '/api/setup/accounts/reset', {});
  toast('Cuentas borradas: vuelve a añadirlas');
  await done();
}

export async function removeAccount(existing, done) {
  if (!confirm(`¿Quitar la cuenta ${existing.connector} de Minigit? Su token se borra de este equipo; en el servicio no cambia nada.`)) return;
  await api('POST', '/api/setup/accounts/remove', { family: existing.family, account: existing.account ?? '' });
  toast('Cuenta quitada');
  await done();
}
