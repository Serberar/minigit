import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

const { webUrlOf } = (await import(String(new URL('../../web/js/views/share.js', import.meta.url)))) as { webUrlOf: (remote: string) => string | null };

// La página web de un repositorio que se comparte, a partir de su dirección git.
describe('compartir: página web de un repositorio', () => {
  it('de https, git@host:ruta y ssh://, sin .git ni credenciales ni puerto ssh', () => {
    assert.equal(webUrlOf('https://forja.example/ana/web.git'), 'https://forja.example/ana/web');
    assert.equal(webUrlOf('https://forja.example:8443/grupo/sub/web'), 'https://forja.example:8443/grupo/sub/web');
    assert.equal(webUrlOf('https://usuario@forja.example/ana/web.git'), 'https://forja.example/ana/web');
    assert.equal(webUrlOf('git@forja.example:ana/web.git'), 'https://forja.example/ana/web');
    assert.equal(webUrlOf('ssh://git@forja.example:2222/ana/web.git'), 'https://forja.example/ana/web');
  });

  it('una ruta local o algo raro no tiene página', () => {
    for (const r of ['C:\\repos\\web.git', '/srv/repos/web.git', 'file:///srv/web.git', 'javascript:alert(1)']) assert.equal(webUrlOf(r), null, r);
  });
});
