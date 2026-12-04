// Carpetas de este ordenador: el campo para elegir una (con la ventana del sistema), qué va a pasar con ella y
// conectarla a un proyecto de Minigit. Lo usan Inicio (nuevo proyecto, carpeta de trabajo) y Este equipo.
import { $, api, busy, esc, openModal, plural, toast } from '../core.js';

const quote = (s) => (/\s/.test(s) ? `"${s}"` : s);

// Las opciones del desplegable de proyecto. Si no hay uno que corresponda a la carpeta no se preselecciona
// ninguno: antes quedaba el primero de la lista y la carpeta se conectaba (origin y push) a un proyecto ajeno.
export const mirrorOptions = (mirrors, selected) =>
  `<option value="" disabled ${selected ? '' : 'selected'}>Elige un proyecto…</option>` +
  mirrors.map((m) => `<option value="${esc(m.name)}" ${m.name === selected ? 'selected' : ''}>${esc(m.name)}</option>`).join('');

// Un campo de ruta con su botón "Elegir carpeta…" (la ventana del sistema). Sin esa ventana, se escribe la ruta.
export const folderField = (label, help) => `
  <label>${label} ${help ? `<small>${help}</small>` : ''}
    <span class="folder-pick"><input name="path" required autocomplete="off" spellcheck="false" placeholder="C:\\Users\\tú\\Proyectos\\mi-proyecto"><button type="button" data-action="pick">Elegir carpeta…</button></span>
  </label>`;

export function wirePicker(form, title, onPath) {
  const button = $('[data-action="pick"]', form);
  button.onclick = () =>
    void busy(button, async () => {
      const r = await api('POST', '/api/local/pick-folder', { title });
      if (!r.supported) return toast('Este sistema no tiene la ventana para elegir carpeta: escribe la ruta.', true);
      if (!r.path) return;
      form.path.value = r.path;
      await onPath?.(r.path);
    });
  let timer;
  form.path.oninput = () => {
    clearTimeout(timer);
    timer = setTimeout(() => void onPath?.(form.path.value.trim()), 500);
  };
}

// Qué va a pasar con la carpeta elegida, en palabras normales.
export async function describeFolder(form, path) {
  const box = $('#folder-preview', form);
  const submit = $('[type=submit]', form);
  if (!path) {
    box.innerHTML = '';
    return null;
  }
  box.innerHTML = '<p class="muted small">Mirando la carpeta…</p>';
  try {
    const p = await api('POST', '/api/local/preview-folder', { path });
    submit.disabled = Boolean(p.blocked);
    box.innerHTML = p.blocked
      ? `<p class="note">${esc(p.blocked)}</p>`
      : `${
          p.isRepo
            ? `<p class="small">Esta carpeta ya usa git${p.branch ? ` (rama <code>${esc(p.branch)}</code>)` : ''}. Su <code>origin</code> pasará a ser Minigit${p.remotes.some((r) => r.name === 'origin') ? ' (el de ahora se guarda como "plataforma")' : ''} y se subirán sus ramas.${p.files ? ` Tiene ${plural(p.files, 'cambio')} sin guardar: no se tocan.` : ''}</p>`
            : `<p class="small">Esta carpeta aún no usa git. Se guardará en un primer commit con <strong>${plural(p.files, 'archivo')}</strong>${p.sample.length ? ` (${p.sample.slice(0, 4).map(esc).join(', ')}${p.files > 4 ? '…' : ''})` : ''} y se subirá.</p>
               <label>Mensaje del primer commit <input name="message" value="Primer commit" maxlength="200"></label>`
        }
        ${p.warnings.map((w) => `<p class="note">${esc(w)}</p>`).join('')}`;
    return p;
  } catch (err) {
    box.innerHTML = `<p class="note">${esc(err.message)}</p>`;
    submit.disabled = true;
    return null;
  }
}

// Conectar una carpeta de este ordenador a un proyecto de Minigit ("Hazlo por mí"): si no usa git, se prepara con
// un primer commit; su origin pasa a ser Minigit y se sube todo. `mirrors`: los proyectos entre los que elegir.
export function linkFolder(mirrors, done) {
  if (!mirrors.length) return toast('Todavía no hay proyectos en Minigit: crea uno o pasa uno a Minigit desde Inicio.', true);
  const commands = (m) => `git remote rename origin plataforma
git remote add origin ${m ? quote(m.pushUrl) : '<elige antes el proyecto>'}
git push -u origin --all
git push origin --tags`;
  openModal(
    `<h3>Conectar una carpeta a Minigit</h3>
    <p class="muted">Elige la carpeta de este ordenador donde trabajas en un proyecto. Minigit la conecta: a partir de ahí, tus <code>git push</code> van a Minigit y él los copia a todos tus servicios.</p>
    <form>
      ${folderField('Carpeta del proyecto', '')}
      <div id="folder-preview"></div>
      <label>Proyecto de Minigit <select name="mirror" required>${mirrorOptions(mirrors, null)}</select></label>
      <details class="small"><summary>Prefiero hacerlo yo</summary>
        <p class="muted">En la carpeta del proyecto (si aún no usa git, antes <code>git init</code>, <code>git add .</code> y <code>git commit -m "Primer commit"</code>):</p>
        <pre class="cmd" id="link-commands">${esc(commands(null))}</pre>
      </details>
      <div class="modal-actions"><button type="button" data-action="close">Cancelar</button><button type="submit" class="primary">Hazlo por mí</button></div>
    </form>`,
    {
      onSubmit: async (fd) => {
        const mirror = String(fd.get('mirror') ?? '');
        if (!mirror) throw new Error('Elige el proyecto de Minigit al que conectar la carpeta.');
        await api('POST', '/api/local/link-folder', { path: String(fd.get('path') ?? '').trim(), mirror, message: String(fd.get('message') ?? '') });
        toast(`Carpeta conectada a ${mirror}`);
        await done();
      },
    },
  );
  const form = $('#modal form');
  form.mirror.onchange = () => ($('#link-commands', form).textContent = commands(mirrors.find((m) => m.name === form.mirror.value) ?? null));
  wirePicker(form, 'Elige la carpeta del proyecto', async (path) => {
    await describeFolder(form, path);
    // Si la carpeta se llama como un proyecto, se propone ese.
    const last = (path.split(/[\\/]/).filter(Boolean).pop() ?? '').toLowerCase();
    if (mirrors.some((m) => m.name === last)) form.mirror.value = last;
    form.mirror.onchange();
  });
}
