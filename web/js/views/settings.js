// Ajustes: la instalación (servidor, conectores, puesta al día, avisos por correo, token de acceso, límites) y
// esta interfaz (tema y atajos). La configuración se cambia con variables de entorno: aquí se ve cómo está.
import { ago, api, busy, bytes, esc, plural, toast, when } from '../core.js';
import { getTheme, setTheme } from '../theme.js';
import { SHORTCUTS } from '../shortcuts.js';

const SECURE = { tls: 'TLS', starttls: 'STARTTLS', none: 'sin cifrar' };

export async function settingsPage(_params, view) {
  let [s, connectors] = await Promise.all([api('GET', '/api/settings'), api('GET', '/api/connectors')]);
  const theme = getTheme();

  const reconcileFacts = (r) => `
    <dl class="facts">
      <dt>Cada</dt><dd>${r.everySeconds} s: reintenta lo pendiente y replica lo que llegó sin replicarse</dd>
      <dt>Consulta las plataformas</dt><dd>${r.pollMinutes ? `cada ${r.pollMinutes} min` : 'nunca (solo con los webhooks)'}</dd>
      <dt>Última vuelta</dt><dd>${r.last ? `${ago(r.last.at)}: ${r.last.retried} reintentos, ${r.last.synced} ramas replicadas, ${r.last.pulled} cambios traídos` : '<span class="muted">aún ninguna desde que arrancó</span>'}</dd>
    </dl>
    ${r.last?.errors.length ? `<p class="note">Problemas en la última vuelta:</p><ul class="history">${r.last.errors.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}`;

  view.innerHTML = `
    <div class="intro"><div><h2>Ajustes</h2><p>Cómo está configurada esta instalación de Minigit (se cambia con variables de entorno, ver el README) y las preferencias de esta interfaz.</p></div></div>
    <div class="repo-layout">
      <div class="col">
        <div class="card" id="server-card">
          <h3>Servidor</h3>
          <dl class="facts">
            <dt>Versión</dt><dd>${esc(s.version)}</dd>
            <dt>En marcha</dt><dd title="${esc(when(s.startedAt))}">desde ${ago(s.startedAt)}</dd>
            <dt>Dónde se ejecuta</dt><dd>${s.local ? 'En este equipo: «Este equipo» está disponible.' : 'En un servidor: «Este equipo» está desactivado.'}</dd>
            <dt>Dirección</dt><dd><code>${esc(s.serverUrl)}</code></dd>
            <dt>Dirección pública</dt><dd>${s.publicUrl ? `<code>${esc(s.publicUrl)}</code>` : '<span class="muted">sin definir (MINIGIT_PUBLIC_URL): sin webhooks automáticos</span>'}</dd>
            <dt>Datos</dt><dd><code class="path">${esc(s.dataDir)}</code></dd>
            <dt>Disco</dt><dd>${s.diskHealthy ? '<span class="badge ok">Se puede escribir</span>' : '<span class="badge err">No se puede escribir</span>'}</dd>
            <dt>Almacenamiento</dt><dd>${s.storage === 'sqlite' ? 'SQLite (minigit.db)' : 'Archivos JSON'}</dd>
            <dt>Programas</dt><dd>Node ${esc(s.node)} · git ${esc(s.git)}</dd>
            <dt>Registro</dt><dd>${esc(s.log.format)}, nivel ${esc(s.log.level)}</dd>
          </dl>
        </div>
        <div class="card">
          <h3>Conectores <span class="muted small">${connectors.filter((c) => c.configured).length} de ${connectors.length} con credenciales</span></h3>
          <ul class="people-list">${connectors
            .map(
              (c) => `<li><span class="grow"><strong>${esc(c.label)}</strong></span>
                ${c.configured ? '<span class="badge ok">Con credenciales</span>' : '<span class="badge neutral">Sin credenciales</span>'}
                <a class="button small" href="#/cuentas/${encodeURIComponent(c.id)}">Ver cuenta</a></li>`,
            )
            .join('')}</ul>
          <p class="muted small spaced-top">Sin credenciales, Minigit no puede replicar en esa plataforma ni usar su API.</p>
        </div>
        <div class="card">
          <h3>Puesta al día</h3>
          <div id="reconcile-facts">${reconcileFacts(s.reconcile)}</div>
          <div class="actions spaced-top"><button data-action="reconcile">Poner al día ahora</button></div>
        </div>
      </div>
      <div class="col">
        <div class="card">
          <h3>Avisos</h3>
          ${
            s.email
              ? `<dl class="facts">
                  <dt>Por correo a</dt><dd>${s.email.to.map((x) => esc(x)).join(', ')}</dd>
                  <dt>Desde</dt><dd>${esc(s.email.from)}</dd>
                  <dt>Servidor</dt><dd><code>${esc(s.email.host)}:${s.email.port}</code> (${SECURE[s.email.secure] ?? esc(s.email.secure)})</dd>
                </dl>`
              : '<p class="muted">Sin correo: los avisos (cambios pendientes, divergencias, fallos) van al registro y a la actividad. Para recibirlos por correo, define SMTP_HOST, SMTP_FROM y MINIGIT_NOTIFY_EMAIL.</p>'
          }
          <div class="actions spaced-top"><button data-action="test-notify">Probar avisos</button></div>
        </div>
        <div class="card">
          <h3>Token de acceso</h3>
          <p>${
            s.token.source === 'env'
              ? 'Viene de la variable MINIGIT_API_TOKEN. Para cambiarlo, cambia la variable y reinicia Minigit.'
              : `Generado por Minigit y guardado en <code class="path">${esc(s.token.file)}</code>. Para cambiarlo, borra ese archivo (o define MINIGIT_API_TOKEN) y reinicia Minigit.`
          }</p>
          <p class="muted small">Sirve para entrar en esta interfaz y para la API. Al cambiarlo, todas las sesiones tienen que volver a entrar.</p>
        </div>
        <div class="card">
          <h3>Límites</h3>
          <dl class="facts">
            <dt>Tamaño de un push</dt><dd>hasta ${bytes(s.limits.maxPushBytes)}</dd>
            <dt>Tiempo de una operación git</dt><dd>${s.limits.gitTimeoutSeconds} s</dd>
            ${s.local ? `<dt>Dónde busca proyectos</dt><dd>${s.localRoots.length ? s.localRoots.map((r) => `<code class="path">${esc(r)}</code>`).join(' ') : 'los discos o la carpeta del usuario'}</dd>` : ''}
          </dl>
        </div>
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
    const btn = e.target.closest('[data-action]');
    if (!btn) return;
    if (btn.dataset.action === 'test-notify') {
      void busy(btn, async () => {
        const r = await api('POST', '/api/notifications/test');
        toast(r.results.join(' '));
      });
    }
    if (btn.dataset.action === 'reconcile') {
      void busy(btn, async () => {
        const last = await api('POST', '/api/reconcile');
        s = { ...s, reconcile: { ...s.reconcile, last } };
        view.querySelector('#reconcile-facts').innerHTML = reconcileFacts(s.reconcile);
        toast(last.errors.length ? `Hecho, con ${plural(last.errors.length, 'problema')}` : 'Todo al día');
      });
    }
  };
}
