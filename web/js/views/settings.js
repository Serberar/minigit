// Ajustes: la instalación (servidor, conectores, puesta al día, avisos por correo, token de acceso, límites) y
// esta interfaz (tema y atajos). La configuración se cambia con variables de entorno: aquí se ve cómo está.
import { ago, api, busy, bytes, esc, plural, toast, when } from '../core.js';
import { getTheme, setTheme } from '../theme.js';
import { SHORTCUTS } from '../shortcuts.js';

export async function settingsPage(_params, view) {
  let [s, connectors] = await Promise.all([api('GET', '/api/settings'), api('GET', '/api/connectors')]);
  let [desktop, me, work, deleteKey] = await Promise.all([
    s.desktop ? api('GET', '/api/desktop') : null,
    s.local ? api('GET', '/api/local/identity') : null,
    s.local ? api('GET', '/api/local/work-folder').catch(() => null) : null,
    api('GET', '/api/delete-key').catch(() => null),
  ]);
  const keyForm = (set) => `
    <form id="key-form">
      ${set ? '<label>Clave de ahora <input name="current" type="password" required autocomplete="current-password"></label>' : ''}
      <label>${set ? 'Clave nueva' : 'Clave'} <small>al menos 6 caracteres</small><input name="key" type="password" required minlength="6" maxlength="200" autocomplete="new-password"></label>
      <label>Repítela <input name="repeat" type="password" required minlength="6" maxlength="200" autocomplete="new-password"></label>
      <div class="modal-actions"><button type="submit" class="primary">${set ? 'Cambiar clave' : 'Guardar clave'}</button></div>
    </form>`;
  const theme = getTheme();

  const reconcileFacts = (r) => `
    <dl class="facts">
      <dt>Cada</dt><dd>${r.everySeconds} s: reintenta lo pendiente y replica lo que llegó sin replicarse</dd>
      <dt>Consulta las plataformas</dt><dd>${r.pollMinutes ? `cada ${r.pollMinutes} min` : 'nunca'}</dd>
      <dt>Última vuelta</dt><dd>${r.last ? `${ago(r.last.at)}: ${r.last.retried} reintentos, ${r.last.synced} ramas replicadas, ${r.last.pulled} cambios traídos` : '<span class="muted">aún ninguna desde que arrancó</span>'}</dd>
    </dl>
    ${r.last?.errors.length ? `<p class="note">Problemas en la última vuelta:</p><ul class="history">${r.last.errors.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}`;

  view.innerHTML = `
    <div class="intro"><div><h2>Ajustes</h2><p>${s.desktop ? 'Cómo funciona Minigit en este equipo. Las cuentas de las plataformas se configuran en <a href="#/cuentas">Cuentas</a>.' : 'Cómo está configurada esta instalación de Minigit (se cambia con variables de entorno, ver el README) y las preferencias de esta interfaz.'}</p></div></div>
    <div class="settings-grid">
      ${
        work
          ? `<div class="card" id="work-card">
              <h3>Carpeta de trabajo</h3>
              <p class="muted small">Donde se descargan tus proyectos (cada uno en su carpeta) y donde Minigit busca los que ya tienes en este ordenador.</p>
              <form id="work-form">
                <label>Carpeta <span class="folder-pick"><input name="path" required autocomplete="off" spellcheck="false" value="${esc(work.path ?? '')}" placeholder="${esc(work.home)}\\Proyectos"><button type="button" data-action="pick-work">Elegir carpeta…</button></span></label>
                <div class="modal-actions"><button type="submit" class="primary">Guardar</button></div>
              </form>
            </div>`
          : ''
      }
      ${
        me
          ? `<div class="card" id="identity-card">
              <h3>Tu firma en los commits</h3>
              <p class="muted small">El nombre y el correo que git pone en cada commit que hagas en este equipo.</p>
              <form id="identity-form">
                <label>Nombre <input name="name" required maxlength="100" value="${esc(me.name)}" autocomplete="name"></label>
                <label>Correo <input name="email" type="email" required maxlength="200" value="${esc(me.email)}" autocomplete="email"></label>
                <div class="modal-actions"><button type="submit" class="primary">Guardar</button></div>
              </form>
            </div>`
          : ''
      }
      ${
        deleteKey
          ? `<div class="card" id="key-card">
              <h3>Clave para borrar</h3>
              <p class="muted small">Minigit la pide antes de borrar repositorios en tus servicios (Inicio, Borrar). Solo guarda una huella: si la olvidas, no se puede recuperar, solo cambiarla con la de ahora.</p>
              <p class="small">${deleteKey.set ? '<span class="badge ok">Puesta</span>' : '<span class="badge neutral">Sin poner</span> Sin ella no se puede borrar nada.'}</p>
              <div id="key-body">${keyForm(deleteKey.set)}</div>
            </div>`
          : ''
      }
      ${
        desktop
          ? `<div class="card" id="desktop-card">
              <h3>App de escritorio</h3>
              <p class="muted">Minigit funciona en este equipo en segundo plano: replica tus push y cada ${s.reconcile.pollMinutes || '?'} min mira si algo ha cambiado en las plataformas. Mientras está cerrado no replica; al volver a abrirlo se pone al día solo.</p>
              <label class="choice"><input type="checkbox" id="autostart" ${desktop.autostart ? 'checked' : ''}> Arrancar Minigit al iniciar sesión</label>
              <div class="actions spaced-top"><button class="danger subtle" data-action="quit">Salir de Minigit</button></div>
            </div>`
          : ''
      }
      <div class="card">
        <h3>Puesta al día</h3>
        <div id="reconcile-facts">${reconcileFacts(s.reconcile)}</div>
        <div class="actions spaced-top"><button data-action="reconcile">Poner al día ahora</button></div>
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
        <h3>Avisos</h3>
        <p class="muted">Si un cambio no llega a alguna de tus cuentas, o una tiene cambios distintos, Minigit te avisa junto al reloj y lo apunta en <a href="#/actividad">Actividad</a>.</p>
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
      <div class="card" id="server-card">
        <h3>Servidor</h3>
        <dl class="facts">
          <dt>Versión</dt><dd>${esc(s.version)}</dd>
          <dt>En marcha</dt><dd title="${esc(when(s.startedAt))}">desde ${ago(s.startedAt)}</dd>
          <dt>Dónde se ejecuta</dt><dd>${s.local ? 'En este equipo: «Este equipo» está disponible.' : 'En un servidor: «Este equipo» está desactivado.'}</dd>
          <dt>Dirección</dt><dd><code>${esc(s.serverUrl)}</code></dd>
          <dt>Datos</dt><dd><code class="path">${esc(s.dataDir)}</code></dd>
          <dt>Disco</dt><dd>${s.diskHealthy ? '<span class="badge ok">Se puede escribir</span>' : '<span class="badge err">No se puede escribir</span>'}</dd>
          <dt>Almacenamiento</dt><dd>${s.storage === 'sqlite' ? 'SQLite (minigit.db)' : 'Archivos JSON'}</dd>
          <dt>Programas</dt><dd>Node ${esc(s.node)} · git ${esc(s.git)}</dd>
          <dt>Registro</dt><dd>${esc(s.log.format)}, nivel ${esc(s.log.level)}</dd>
        </dl>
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
        <h3>Atajos de teclado</h3>
        <dl class="facts keys">${SHORTCUTS.map(([k, d]) => `<dt><kbd>${esc(k)}</kbd></dt><dd>${esc(d)}</dd>`).join('')}</dl>
      </div>
    </div>`;
  view.onchange = (e) => {
    if (e.target.name === 'theme') setTheme(e.target.value);
    if (e.target.id === 'autostart') {
      const box = e.target;
      box.disabled = true;
      api('POST', '/api/desktop/autostart', { enabled: box.checked })
        .then((r) => {
          box.checked = r.autostart;
          toast(r.autostart ? 'Minigit arrancará al iniciar sesión' : 'Minigit ya no arrancará solo');
        })
        .catch((err) => {
          box.checked = !box.checked;
          toast(err.message, true);
        })
        .finally(() => (box.disabled = false));
    }
  };
  view.onsubmit = (e) => {
    if (e.target.id === 'work-form') {
      e.preventDefault();
      const form = e.target;
      return void busy(form.querySelector('[type=submit]'), async () => {
        work = await api('POST', '/api/local/work-folder', { path: form.path.value.trim() });
        form.path.value = work.path ?? '';
        toast('Carpeta de trabajo guardada: se buscan ahí tus proyectos');
      });
    }
    if (e.target.id === 'key-form') {
      e.preventDefault();
      const form = e.target;
      return void busy(form.querySelector('[type=submit]'), async () => {
        if (form.key.value !== form.repeat.value) throw new Error('Las dos claves no coinciden.');
        await api('POST', '/api/delete-key', { key: form.key.value, ...(form.current ? { current: form.current.value } : {}) });
        const was = deleteKey.set;
        deleteKey = { set: true };
        view.querySelector('#key-card .small:not(.muted)').innerHTML = '<span class="badge ok">Puesta</span>';
        view.querySelector('#key-body').innerHTML = keyForm(true);
        toast(was ? 'Clave para borrar cambiada' : 'Clave para borrar guardada');
      });
    }
    if (e.target.id !== 'identity-form') return;
    e.preventDefault();
    const form = e.target;
    void busy(form.querySelector('[type=submit]'), async () => {
      await api('POST', '/api/local/identity', Object.fromEntries(new FormData(form)));
      toast('Firma guardada');
    });
  };
  view.onclick = (e) => {
    const btn = e.target.closest('[data-action]');
    if (!btn) return;
    if (btn.dataset.action === 'pick-work') {
      return void busy(btn, async () => {
        const r = await api('POST', '/api/local/pick-folder', { title: 'Elige tu carpeta de trabajo' });
        if (!r.supported) return toast('Este sistema no tiene la ventana para elegir carpeta: escribe la ruta.', true);
        if (r.path) view.querySelector('#work-form').path.value = r.path;
      });
    }
    if (btn.dataset.action === 'quit') {
      if (!confirm('¿Salir de Minigit? Mientras esté cerrado no replicará tus push (lo hará al volver a abrirlo).')) return;
      void busy(btn, async () => {
        await api('POST', '/api/desktop/quit');
        document.body.innerHTML = '<main class="closed"><h2>Minigit se ha cerrado</h2><p>Vuelve a abrirlo desde el menú Inicio cuando quieras.</p></main>';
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
