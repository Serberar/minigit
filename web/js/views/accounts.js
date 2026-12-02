// Cuentas: las que tienes conectadas (y nada más), y añadir otra de cualquier servicio que tenga Minigit.
// Puede haber varias del mismo servicio: cada una es un destino más para tus proyectos.
import { $, api, esc, permissionsNote, toast } from '../core.js';
import { accountForm, loadSetup, removeAccount, resetAccounts, savedAccount, setupNote } from './account-setup.js';

export async function accountsPage(_params, view) {
  const [accounts, setup] = await Promise.all([api('GET', '/api/accounts'), loadSetup()]);
  const reload = () => accountsPage(_params, view);
  // Solo las conectadas: las que tienen credenciales (guardadas aquí o en el entorno).
  const connected = accounts.filter((a) => a.configured);
  const familyOf = (a) => setup?.families.find((f) => a.platform === f.id || a.platform.startsWith(`${f.id}-`)) ?? null;
  view.innerHTML = `
    <div class="intro">
      <div><h2>Cuentas</h2><p>Las cuentas de tus servicios con las que trabaja Minigit. Puedes tener varias del mismo servicio: cada una es un sitio más donde guardar tus proyectos.</p>
        ${setup ? setupNote(setup) : '<p class="muted small">En esta instalación las cuentas se configuran en el servidor (variables de entorno).</p>'}</div>
      ${
        setup
          ? `<div class="menu-button">
              <button class="primary" data-act="add-menu" aria-haspopup="menu" aria-expanded="false">+ Añadir cuenta ▾</button>
              <div class="menu" role="menu" hidden>
                ${setup.families.map((f) => `<button role="menuitem" data-act="add" data-family="${esc(f.id)}">${esc(f.label)}</button>`).join('')}
              </div>
            </div>`
          : ''
      }
    </div>
    ${
      connected.length
        ? `<div class="cards">${connected.map((a) => accountCard(a, setup ? savedAccount(setup, a.platform) : null)).join('')}</div>`
        : `<div class="card empty"><p><strong>Todavía no has conectado ninguna cuenta.</strong></p><p class="muted">${setup ? 'Pulsa "+ Añadir cuenta" y elige tu servicio para que Minigit pueda trabajar con tus proyectos.' : 'Configura los tokens en las variables de entorno del servidor.'}</p></div>`
    }`;

  const menu = $('.menu', view);
  const menuButton = $('[data-act="add-menu"]', view);
  const closeMenu = () => {
    if (!menu) return;
    menu.hidden = true;
    menuButton.setAttribute('aria-expanded', 'false');
  };
  view.onclick = (e) => {
    const btn = e.target.closest('[data-act]');
    if (!btn) return closeMenu();
    const act = btn.dataset.act;
    if (act === 'add-menu') {
      menu.hidden = !menu.hidden;
      menuButton.setAttribute('aria-expanded', String(!menu.hidden));
      return;
    }
    closeMenu();
    if (!setup) return;
    if (act === 'reset-accounts') return void resetAccounts(reload).catch((err) => toast(err.message, true));
    if (act === 'add') {
      const family = setup.families.find((f) => f.id === btn.dataset.family);
      // Si ya hay una cuenta de ese servicio, la nueva necesita un nombre.
      const needsName = accounts.some((a) => a.configured && (a.platform === family.id || a.platform.startsWith(`${family.id}-`)));
      return accountForm(family, null, needsName, reload);
    }
    const account = connected.find((a) => a.platform === btn.dataset.connector);
    const saved = account ? savedAccount(setup, account.platform) : null;
    if (act === 'change' && saved) return accountForm(familyOf(account), saved, false, reload);
    if (act === 'remove' && saved) return void removeAccount(saved, reload).catch((err) => toast(err.message, true));
  };
}

function accountCard(a, saved) {
  const state = a.error
    ? '<span class="badge err">El token falla</span>'
    : a.account && a.permissions?.missing.some((m) => !m.feature)
      ? '<span class="badge warn">Faltan permisos</span>'
      : a.account
      ? '<span class="badge ok">Conectada</span>'
      : a.automate
        ? '<span class="badge warn">Sin comprobar</span>'
        : '<span class="badge warn">Solo git</span>';
  const who = a.account ? `${esc(a.account.name && a.account.name !== a.account.login ? `${a.account.name} · ` : '')}@${esc(a.account.login)}` : '';
  return `
    <div class="card account">
      <div class="card-head"><div class="grow"><h3>${esc(a.label)} ${state}</h3>${who ? `<div class="muted small">${who}</div>` : ''}</div></div>
      ${
        a.error
          ? `<p class="note">${esc(a.error)}</p><p class="small">${
              /no responde/.test(a.error)
                ? 'Minigit no pudo conectar con el servicio: revisa tu conexión a internet o, si es de empresa, la dirección del servidor (en "Cambiar token").'
                : saved
                  ? 'Seguramente el token ha caducado o le faltan permisos: crea uno nuevo y pulsa "Cambiar token".'
                  : 'Revisa su token en las variables de entorno del servidor.'
            }</p>`
          : !a.automate
            ? '<p class="muted small">Minigit puede subir y bajar con esta cuenta, pero no usar su API (crear repositorios, listarlos...).</p>'
            : `${permissionsNote(a.label, a.permissions)}${permissionsNote(a.label, a.permissions, 'delete')}`
      }
      <div class="acc-foot">
        ${a.automate && !a.error ? `<a class="button" href="#/?pestana=${encodeURIComponent(a.platform)}">Ver sus proyectos</a>` : ''}
        ${saved ? `<button data-act="change" data-connector="${esc(a.platform)}"${a.error ? ' class="primary"' : ''}>Cambiar token</button>` : ''}
        ${saved ? `<button class="danger subtle" data-act="remove" data-connector="${esc(a.platform)}">Quitar</button>` : ''}
        ${!saved && a.configured ? '<span class="muted small">Configurada en el entorno</span>' : ''}
      </div>
    </div>`;
}
