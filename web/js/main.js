// Arranque de la interfaz: sesión, menú, páginas y atajos.
import { $, api, busy, esc, serverInfo, toast, whenUnauthorized } from './core.js';
import { currentPath, go, render, route } from './router.js';
import { installShortcuts } from './shortcuts.js';
import { applyTheme } from './theme.js';
import { accountsPage } from './views/accounts.js';
import { activityPage } from './views/activity.js';
import { computerPage } from './views/computer.js';
import { projectPage } from './views/project.js';
import { mirrorPage } from './views/mirror.js';
import { homePage } from './views/home.js';
import { settingsPage } from './views/settings.js';

applyTheme();

route('/', 'inicio', homePage);
// La lista de proyectos está en Inicio (los enlaces antiguos siguen valiendo).
route('/espejos', 'inicio', () => go('/'));
route('/espejos/:name', 'espejos', mirrorPage);
route('/espejos/:name/:tab', 'espejos', mirrorPage);
route('/espejos/:name/:tab/:arg', 'espejos', mirrorPage);
route('/cuentas', 'cuentas', accountsPage);
// Los proyectos de una cuenta están en su pestaña de Inicio.
route('/cuentas/:platform', 'inicio', ({ platform }) => go(`/?pestana=${encodeURIComponent(platform)}`));
route('/actividad', 'actividad', activityPage);
route('/equipo', 'equipo', computerPage);
route('/equipo/proyecto', 'equipo', projectPage);
// La identidad por carpeta se quitó: la firma está en Ajustes.
route('/equipo/identidad', 'ajustes', () => go('/ajustes'));
route('/ajustes', 'ajustes', settingsPage);

/* ---------- Sesión ---------- */

let afterLogin = '/';

function showLogin() {
  if (!$('#app').hidden) afterLogin = currentPath();
  $('#app').hidden = true;
  $('#login').hidden = false;
  $('#login input').focus();
}

async function showApp() {
  $('#login').hidden = true;
  $('#app').hidden = false;
  const info = await serverInfo().catch(() => null);
  if (info) {
    $('#version').textContent = `Versión ${info.version}`;
    $('#where').textContent = info.local ? 'En este equipo' : 'En el servidor';
    // Lo que trabaja con este ordenador solo aparece con Minigit en local.
    $('#sidebar a[data-section="equipo"]').hidden = !info.local;
  }
  if (!location.hash || location.hash === '#/') location.hash = afterLogin;
  await render();
  // Actualizaciones (solo la app de escritorio): el aviso si ya se sabe que hay una versión nueva.
  if (info?.desktop) {
    $('#check-update').hidden = false;
    showUpdate(await api('GET', '/api/desktop/update').catch(() => null));
  }
}

// El aviso de versión nueva, arriba de todo: con su botón Actualizar (si se puede) y sus novedades.
function showUpdate(u) {
  const banner = $('#update-banner');
  let later = null;
  try {
    later = sessionStorage.getItem('minigit.actualizacion.luego');
  } catch {
    // Sin almacenamiento: el aviso sale siempre.
  }
  if (!u?.available || (later === u.available && !u.installing)) {
    banner.hidden = true;
    return;
  }
  banner.hidden = false;
  banner.innerHTML = `<span><strong>Hay una versión nueva de Minigit: ${esc(u.available)}</strong> <span class="muted small">(tienes la ${esc(u.current)})</span></span>
    ${u.page ? `<button class="link-button" data-update="notes">Ver novedades</button>` : ''}
    ${u.canInstall ? '<button class="primary small" data-update="install">Actualizar</button>' : u.page ? '<button class="small" data-update="notes">Descargar</button>' : ''}
    <button class="link-button" data-update="later">Más tarde</button>
    ${u.error ? `<p class="note small">${esc(u.error)}</p>` : ''}`;
  banner.onclick = (e) => {
    const btn = e.target.closest('[data-update]');
    if (!btn) return;
    if (btn.dataset.update === 'notes') return void api('POST', '/api/desktop/open-link', { url: u.page }).catch((err) => toast(err.message, true));
    if (btn.dataset.update === 'later') {
      try {
        sessionStorage.setItem('minigit.actualizacion.luego', u.available);
      } catch {
        // Sin almacenamiento: solo se oculta ahora.
      }
      banner.hidden = true;
      return;
    }
    void busy(btn, async () => {
      btn.textContent = 'Descargando…';
      await api('POST', '/api/desktop/update/install');
      banner.innerHTML = `<span><strong>Actualizando a la ${esc(u.available)}…</strong> Minigit se cierra y se abre la versión nueva en unos segundos.</span>`;
      waitForVersion(u.available);
    });
  };
}

// Cuando contesta la versión nueva, se recarga la página (si la nueva ya abrió su ventana, esta se puede cerrar).
// Si a los 3 minutos sigue contestando la de antes, la instalación no se hizo: se dice y se puede reintentar.
function waitForVersion(version) {
  const until = Date.now() + 3 * 60_000;
  const poll = async () => {
    const info = await fetch('/api/info').then((r) => (r.ok ? r.json() : null), () => null);
    if (info?.version === version) return location.reload();
    if (Date.now() > until && info) return showUpdate(await api('GET', '/api/desktop/update').catch(() => null));
    setTimeout(() => void poll(), 2000);
  };
  setTimeout(() => void poll(), 4000);
}

$('#check-update').addEventListener('click', (e) =>
  void busy(e.currentTarget, async () => {
    const u = await api('POST', '/api/desktop/update/check');
    showUpdate(u);
    if (u.error) toast(u.error, true);
    else if (!u.available) toast(`Tienes la última versión (${u.current})`);
  }),
);

whenUnauthorized(showLogin);

$('#login-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const form = e.target;
  const token = String(new FormData(form).get('token') ?? '');
  void busy(form.querySelector('[type=submit]'), async () => {
    await api('POST', '/api/session', { token });
    form.reset();
    if (afterLogin && afterLogin !== '/') location.hash = afterLogin;
    await showApp();
  });
});

$('#logout').addEventListener('click', async () => {
  await api('DELETE', '/api/session').catch(() => undefined);
  location.hash = '';
  showLogin();
});

$('#menu-toggle').addEventListener('click', () => {
  const open = document.body.classList.toggle('menu-open');
  $('#menu-toggle').setAttribute('aria-expanded', String(open));
});
$('#sidebar').addEventListener('click', (e) => {
  if (e.target.closest('a')) document.body.classList.remove('menu-open');
});
// En el móvil, tocar fuera del menú lo cierra.
document.addEventListener('click', (e) => {
  if (document.body.classList.contains('menu-open') && !e.target.closest('#sidebar, #menu-toggle')) document.body.classList.remove('menu-open');
});

installShortcuts();

try {
  const { authenticated } = await api('GET', '/api/session');
  if (authenticated) await showApp();
  else showLogin();
} catch (err) {
  toast(err.message, true);
}
