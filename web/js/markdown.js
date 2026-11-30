// Markdown sencillo y seguro para mostrar los README: todo el texto se escapa antes de dar formato, así que
// nada del archivo se interpreta como HTML. Admite títulos, párrafos, listas, citas, código, separadores,
// negrita, cursiva, código en línea y enlaces (solo http, https, correo o rutas relativas).
import { esc } from './core.js';

const SAFE_LINK = /^(https?:\/\/|mailto:|#|\.{0,2}\/|[^:]+$)/i;

let resolveLink = (url) => url;

function inline(text) {
  const codes = [];
  let out = esc(text).replace(/`([^`]+)`/g, (_, code) => {
    codes.push(`<code>${code}</code>`);
    return `\u0000${codes.length - 1}\u0000`;
  });
  out = out
    // Imágenes: la política de seguridad no permite cargarlas de fuera; se muestra su texto como enlace.
    .replace(/!\[([^\]]*)\]\(([^)\s]+)[^)]*\)/g, (_, alt, url) => link(url, `[imagen: ${alt || 'sin texto'}]`))
    .replace(/\[([^\]]+)\]\(([^)\s]+)[^)]*\)/g, (_, label, url) => link(url, label))
    .replace(/\*\*([^*]+)\*\*|__([^_]+)__/g, (_, a, b) => `<strong>${a ?? b}</strong>`)
    .replace(/(^|[^*\w])\*([^*\n]+)\*(?!\w)|(^|[^_\w])_([^_\n]+)_(?!\w)/g, (_, p1, a, p3, b) => `${p1 ?? p3}<em>${a ?? b}</em>`);
  return out.replace(/\u0000(\d+)\u0000/g, (_, i) => codes[Number(i)]);
}

function link(url, label) {
  // `url` ya viene escapado; se deshace solo &amp; para comprobar el esquema.
  const raw = url.replace(/&amp;/g, '&');
  if (!SAFE_LINK.test(raw)) return label;
  const external = /^https?:\/\//i.test(raw);
  const href = external || /^(mailto:|#)/i.test(raw) ? url : esc(resolveLink(raw));
  return `<a href="${href}"${external ? ' target="_blank" rel="noopener noreferrer"' : ''}>${label}</a>`;
}

// `options.link(url)`: a dónde lleva un enlace relativo (por ejemplo, al archivo dentro del explorador).
export function markdown(source, options = {}) {
  resolveLink = options.link ?? ((url) => url);
  const lines = String(source).replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const fence = /^\s*(```|~~~)\s*([\w+-]*)/.exec(line);
    if (fence) {
      const body = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith(fence[1])) body.push(lines[i++]);
      i++;
      out.push(`<pre class="code-block"><code>${esc(body.join('\n'))}</code></pre>`);
      continue;
    }
    const heading = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (heading) {
      const level = Math.min(heading[1].length + 1, 6);
      out.push(`<h${level}>${inline(heading[2])}</h${level}>`);
      i++;
      continue;
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      out.push('<hr>');
      i++;
      continue;
    }
    if (/^\s*>/.test(line)) {
      const body = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) body.push(lines[i++].replace(/^\s*>\s?/, ''));
      out.push(`<blockquote>${markdown(body.join('\n'))}</blockquote>`);
      continue;
    }
    const item = /^\s*([-*+]|\d+[.)])\s+/.exec(line);
    if (item) {
      const ordered = /\d/.test(item[1]);
      const items = [];
      while (i < lines.length && /^\s*([-*+]|\d+[.)])\s+/.test(lines[i])) {
        let text = lines[i++].replace(/^\s*([-*+]|\d+[.)])\s+/, '');
        // Las líneas siguientes con sangría siguen en el mismo elemento.
        while (i < lines.length && /^\s{2,}\S/.test(lines[i]) && !/^\s*([-*+]|\d+[.)])\s+/.test(lines[i])) text += ` ${lines[i++].trim()}`;
        const task = /^\[( |x)\]\s+/i.exec(text);
        items.push(task ? `<li class="task">${task[1].trim() ? '☑' : '☐'} ${inline(text.slice(task[0].length))}</li>` : `<li>${inline(text)}</li>`);
      }
      out.push(ordered ? `<ol>${items.join('')}</ol>` : `<ul>${items.join('')}</ul>`);
      continue;
    }
    if (!line.trim()) {
      i++;
      continue;
    }
    const para = [];
    while (i < lines.length && lines[i].trim() && !/^(\s*(```|~~~|>|#{1,6}\s)|\s*([-*+]|\d+[.)])\s+)/.test(lines[i])) para.push(lines[i++].trim());
    out.push(`<p>${inline(para.join(' '))}</p>`);
  }
  return out.join('\n');
}
