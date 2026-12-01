// Atajos de teclado. No actúan mientras se escribe en un campo ni con una ventana abierta.
import { $, closeModal } from './core.js';
import { go, render } from './router.js';
import { toggleTheme } from './theme.js';

export const SHORTCUTS = [
  ['/', 'Buscar'],
  ['g i', 'Ir a Inicio (tus proyectos)'],
  ['g c', 'Ir a Cuentas'],
  ['g q', 'Ir a Este equipo'],
  ['g v', 'Ir a Actividad'],
  ['g a', 'Ir a Ajustes'],
  ['n', 'Nuevo proyecto'],
  ['r', 'Actualizar la página'],
  ['t', 'Cambiar entre tema claro y oscuro'],
  ['Esc', 'Cerrar la ventana abierta'],
];

const GO = { i: '/', c: '/cuentas', q: '/equipo', v: '/actividad', a: '/ajustes' };

export function installShortcuts() {
  let pendingG = 0;
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') return closeModal();
    const t = e.target;
    if (e.ctrlKey || e.metaKey || e.altKey || $('#modal').open) return;
    if (t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
    if (Date.now() - pendingG < 1500 && GO[e.key]) {
      pendingG = 0;
      e.preventDefault();
      return go(GO[e.key]);
    }
    switch (e.key) {
      case 'g':
        pendingG = Date.now();
        return;
      case '/': {
        const search = $('#view input[type=search]');
        if (search) {
          e.preventDefault();
          search.focus();
        }
        return;
      }
      case 'n':
        e.preventDefault();
        return go('/?nuevo=1');
      case 'r':
        e.preventDefault();
        return void render();
      case 't':
        return toggleTheme();
    }
  });
}
