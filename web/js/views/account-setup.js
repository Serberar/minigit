// Credenciales de las cuentas desde la interfaz (solo en la app de escritorio): añadir, cambiar y quitar.
// Los tokens nunca vuelven del servidor: un campo de token vacío deja el que había.
import { $, api, esc, openModal, serverInfo, toast } from '../core.js';

const PROTECTION = {
  dpapi: 'cifradas con la protección de datos de Windows (DPAPI), ligadas a tu usuario',
  keychain: 'cifradas, con la clave en el Llavero',
  'secret-service': 'cifradas, con la clave en el llavero del escritorio',
  file: 'cifradas, pero con la clave en un archivo de la carpeta de datos: este sistema no ofrece un llavero',
};

// null si las cuentas no se configuran desde aquí (Minigit en un servidor).
export async function loadSetup() {
  if (!(await serverInfo()).desktop) return null;
  return api('GET', '/api/setup/accounts');
}

export function setupIntro(setup) {
  const where = setup.protection ? `Se guardan en este equipo, ${PROTECTION[setup.protection] ?? esc(setup.protection)}.` : 'Se guardarán cifradas en este equipo.';
  return `<p>Las plataformas con las que trabaja Minigit. ${where}</p>
    ${setup.problem ? `<div class="note"><p>${esc(setup.problem)}</p><p class="small">Si tus credenciales siguen en el equipo, cierra y vuelve a abrir Minigit para reintentarlo. Si no, empieza de nuevo y vuelve a introducirlas.</p><button class="danger subtle small" data-act="reset-accounts">Empezar de nuevo</button></div>` : ''}`;
}

// La cuenta guardada de un conector (o la principal de su plataforma aunque aún no tenga nada).
export function accountOf(setup, connector) {
  const saved = setup.accounts.find((a) => a.connector === connector);
  if (saved) return saved;
  const family = setup.families.find((f) => f.id === connector);
  return family ? { family: family.id, account: null, connector, values: {}, secretsSet: [], unsaved: true } : null;
}

export function editAccount(setup, existing, done) {
  const fieldsHtml = (family, current) =>
    family.fields
      .map((f) => {
        const set = current?.secretsSet.includes(f.key);
        const value = f.kind === 'secret' ? '' : (current?.values[f.key] ?? '');
        const hint = f.kind === 'secret' && set ? 'guardado: déjalo vacío para no cambiarlo' : f.help;
        return `<label>${esc(f.label)}${f.required ? '' : ' <small>opcional</small>'} ${hint ? `<small>${esc(hint)}</small>` : ''}
          <input name="f:${esc(f.key)}" type="${f.kind === 'secret' ? 'password' : f.kind === 'url' ? 'url' : 'text'}" value="${esc(value)}" placeholder="${esc(f.placeholder)}"
            autocomplete="off" spellcheck="false" ${f.required && !(f.kind === 'secret' && set) && !value ? 'required' : ''}></label>`;
      })
      .join('');
  const familyOf = (id) => setup.families.find((f) => f.id === id) ?? setup.families[0];
  let family = familyOf(existing?.family);
  openModal(
    `<h3>${existing ? `Credenciales de ${esc(existing.connector)}` : 'Añadir una cuenta'}</h3>
    <form>
      ${
        existing
          ? ''
          : `<label>Plataforma <select name="family">${setup.families.map((f) => `<option value="${esc(f.id)}">${esc(f.label)}</option>`).join('')}</select></label>
             <label>Nombre de la cuenta <small>vacío para la principal; por ejemplo "trabajo" para tener dos cuentas en la misma plataforma</small>
               <input name="account" maxlength="20" pattern="[A-Za-z0-9]*" autocomplete="off"></label>`
      }
      <p class="muted small" id="family-help">${esc(family.help)}</p>
      <div id="family-fields">${fieldsHtml(family, existing)}</div>
      <div class="modal-actions"><button type="button" data-action="close">Cancelar</button><button type="submit" class="primary">Guardar y comprobar</button></div>
    </form>`,
    {
      onInput: (e, form) => {
        if (e.target.name !== 'family') return;
        family = familyOf(e.target.value);
        $('#family-help', form).textContent = family.help;
        $('#family-fields', form).innerHTML = fieldsHtml(family, null);
      },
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
}

export async function resetAccounts(done) {
  if (!confirm('¿Borrar todas las credenciales guardadas en este equipo? Tendrás que volver a introducirlas.')) return;
  await api('POST', '/api/setup/accounts/reset', {});
  toast('Credenciales borradas: vuelve a añadir tus cuentas');
  await done();
}

export async function removeAccount(existing, done) {
  if (!confirm(`¿Quitar las credenciales de ${existing.connector} de este equipo?`)) return;
  await api('POST', '/api/setup/accounts/remove', { family: existing.family, account: existing.account ?? '' });
  toast('Cuenta quitada');
  await done();
}
