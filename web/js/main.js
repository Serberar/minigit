// Arranque de la interfaz: sesión, menú, páginas y atajos.
import { $, api, busy, serverInfo, toast, whenUnauthorized } from './core.js';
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
    $('#version').textContent = `Minigit ${info.version}`;
    $('#where').textContent = info.local ? 'En este equipo' : 'En el servidor';
    // Lo que trabaja con este ordenador solo aparece con Minigit en local.
    $('#sidebar a[data-section="equipo"]').hidden = !info.local;
  }
  if (!location.hash || location.hash === '#/') location.hash = afterLogin;
  await render();
}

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
