// Navegación por la parte "#/..." de la dirección: cada página tiene su enlace, el botón Atrás funciona y una
// página se puede recargar o guardar en marcadores.
import { $, $$, errorBox } from './core.js';

const routes = [];
let leaving = null;
let generation = 0;

// `pattern`: "/espejos/:name". Los parámetros de la consulta llegan en params.query (URLSearchParams). `render(params, view)` pinta la página y puede devolver una función de salida.
export function route(pattern, section, render) {
  const keys = [];
  const regex = new RegExp(
    '^' +
      pattern.replace(/\/:([a-z]+)/g, (_, key) => {
        keys.push(key);
        return '/([^/]+)';
      }) +
      '/?$',
  );
  routes.push({ regex, keys, section, render });
}

export function go(path) {
  if (location.hash === `#${path}`) return render();
  location.hash = path;
}

export function currentPath() {
  return decodeURI(location.hash.slice(1)) || '/';
}

export async function render() {
  // La parte tras ? son parámetros de la página (rama, ruta...): no cuentan para elegirla.
  const [path = '/', search = ''] = (location.hash.slice(1) || '/').split('?');
  const match = routes.map((r) => ({ r, m: r.regex.exec(path) })).find((x) => x.m);
  // Cada navegación tiene su número: si mientras una página carga se va a otra, la primera ya no cuenta.
  const id = ++generation;
  leaving?.();
  leaving = null;
  if (!match) return go('/');
  // Cada página se pinta en su propio contenedor: lo que una página que ya se dejó pinte tarde (al terminar
  // de cargar, o en un refresco) cae en un contenedor que ya no está a la vista, nunca encima de otra.
  const host = $('#view');
  const view = document.createElement('div');
  view.className = 'page';
  host.replaceChildren(view);
  const params = Object.fromEntries(match.r.keys.map((k, i) => [k, decodeURIComponent(match.m[i + 1])]));
  params.query = new URLSearchParams(search);
  for (const link of $$('#sidebar a[data-section]')) {
    const active = link.dataset.section === match.r.section;
    link.classList.toggle('active', active);
    if (active) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  view.innerHTML = '<p class="muted loading">Cargando…</p>';
  host.focus({ preventScroll: true });
  window.scrollTo(0, 0);
  try {
    const exit = await match.r.render(params, view);
    // Se fue a otra página mientras esta cargaba: se para ya lo que haya puesto en marcha (un refresco...).
    if (id !== generation) {
      if (typeof exit === 'function') exit();
      return;
    }
    if (typeof exit === 'function') leaving = exit;
  } catch (err) {
    if (id === generation) view.innerHTML = errorBox(err);
  }
}

window.addEventListener('hashchange', () => void render());
