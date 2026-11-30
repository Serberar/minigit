import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

// El Markdown de la interfaz (web/js/markdown.js), que pinta los README: formato y, sobre todo, seguridad.
const { markdown } = (await import(String(new URL('../../web/js/markdown.js', import.meta.url)))) as { markdown: (s: string, o?: { link?: (u: string) => string }) => string };

describe('Markdown de los README', () => {
  it('da formato a títulos, listas, citas, código, negrita, cursiva y enlaces', () => {
    const html = markdown('# Título\n\nUn **fuerte** y *suave* con `código`.\n\n- uno\n- [x] hecho\n\n1. a\n2. b\n\n> cita\n\n```\nbloque\n```\n\n---\n\n[web](https://example.com)');
    assert.match(html, /<h2>Título<\/h2>/);
    assert.match(html, /<strong>fuerte<\/strong> y <em>suave<\/em> con <code>código<\/code>/);
    assert.match(html, /<ul><li>uno<\/li><li class="task">☑ hecho<\/li><\/ul>/);
    assert.match(html, /<ol><li>a<\/li><li>b<\/li><\/ol>/);
    assert.match(html, /<blockquote><p>cita<\/p><\/blockquote>/);
    assert.match(html, /<pre class="code-block"><code>bloque<\/code><\/pre>/);
    assert.match(html, /<hr>/);
    assert.match(html, /<a href="https:\/\/example.com" target="_blank" rel="noopener noreferrer">web<\/a>/);
  });

  it('nunca deja pasar HTML ni enlaces peligrosos', () => {
    const attacks = [
      '<script>alert(1)</script>',
      '<img src=x onerror=alert(1)>',
      '[x](javascript:alert(1))',
      '[x](JaVaScRiPt:alert(1))',
      '[x](data:text/html,<script>alert(1)</script>)',
      '[x](vbscript:msgbox)',
      '![a](javascript:alert(1))',
      '[x](https://ok.example" onmouseover="alert(1))',
      '`<b>`',
      '```\n</code></pre><script>alert(1)</script>\n```',
      '**<i>x</i>**',
    ];
    for (const a of attacks) {
      const html = markdown(a);
      assert.doesNotMatch(html, /<(script|img|i|b)[\s>]/i, a);
      assert.doesNotMatch(html, /href="\s*(javascript|data|vbscript):/i, a);
      assert.doesNotMatch(html, /\son\w+="/i, a);
    }
  });

  it('los enlaces relativos van a donde diga quien lo pinta', () => {
    const html = markdown('[guía](docs/guia.md) y [arriba](#inicio)', { link: (u) => `#/codigo?path=${u}` });
    assert.match(html, /href="#\/codigo\?path=docs\/guia.md"/);
    assert.match(html, /href="#inicio"/);
  });
});
