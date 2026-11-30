// Ajustes: información del servidor, tema, avisos y atajos de teclado.
import { api, busy, esc, toast } from '../core.js';
import { getTheme, setTheme } from '../theme.js';
import { SHORTCUTS } from '../shortcuts.js';

export async function settingsPage(_params, view) {
  const info = await api('GET', '/api/info');
  const theme = getTheme();
  view.innerHTML = `
    <div class="intro"><div><h2>Ajustes</h2><p>De esta instalación de Minigit y de esta interfaz.</p></div></div>
    <div class="repo-layout">
      <div class="col">
        <div class="card">
          <h3>Servidor</h3>
          <dl class="facts">
            <dt>Versión</dt><dd>${esc(info.version)}</dd>
            <dt>Dónde se ejecuta</dt><dd>${info.local ? 'En este equipo: las funciones de «Este equipo» están disponibles.' : 'En un servidor: las funciones de «Este equipo» están desactivadas.'}</dd>
            <dt>Dirección pública</dt><dd>${info.publicUrl ? esc(info.publicUrl) : '<span class="muted">sin definir</span>'}</dd>
            <dt>Almacenamiento</dt><dd>${info.storage === 'sqlite' ? 'SQLite (minigit.db)' : 'Archivos JSON'}</dd>
          </dl>
        </div>
        <div class="card">
          <h3>Avisos</h3>
          <p class="muted">Minigit avisa de los cambios pendientes, las divergencias y los fallos en su registro y, si está configurado, por correo.</p>
          <button data-action="test-notify">Probar avisos</button>
        </div>
      </div>
      <div class="col">
        <div class="card">
          <h3>Apariencia</h3>
          <fieldset class="choices">
            <legend class="muted">Tema</legend>
            ${[
              ['system', 'Como el sistema'],
              ['light', 'Claro'],
              ['dark', 'Oscuro'],
            ]
              .map(([v, l]) => `<label class="choice"><input type="radio" name="theme" value="${v}" ${theme === v ? 'checked' : ''}> ${l}</label>`)
              .join('')}
          </fieldset>
        </div>
        <div class="card">
          <h3>Atajos de teclado</h3>
          <dl class="facts keys">${SHORTCUTS.map(([k, d]) => `<dt><kbd>${esc(k)}</kbd></dt><dd>${esc(d)}</dd>`).join('')}</dl>
        </div>
      </div>
    </div>`;
  view.onchange = (e) => {
    if (e.target.name === 'theme') setTheme(e.target.value);
  };
  view.onclick = (e) => {
    const btn = e.target.closest('[data-action="test-notify"]');
    if (btn) {
      void busy(btn, async () => {
        const r = await api('POST', '/api/notifications/test');
        toast(r.results.join(' '));
      });
    }
  };
}
