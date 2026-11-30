import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { validPath } from '../../src/application/use-cases/explore-repository.ts';
import { createTestApp, SHA_A, TARGETS } from '../support/fakes.ts';

const kind = (k: string) => (e: unknown) => (e as { kind?: string }).kind === k;

// El explorador del repositorio con dobles: validación de lo que llega de fuera y lo que se pide al adaptador.
describe('explorador del repositorio', () => {
  let t: ReturnType<typeof createTestApp>;
  const x = () => t.app.explore;

  beforeEach(async () => {
    t = createTestApp();
    await t.app.registerMirror.execute({ name: 'proyecto', targets: TARGETS });
  });

  it('las ramas y etiquetas, con la rama por defecto', async () => {
    const r = await x().refs({ mirror: 'proyecto' });
    assert.equal(r.defaultBranch, 'main');
    assert.deepEqual(r.branches.map((b) => b.name), ['main']);
    assert.deepEqual(r.tags, []);
  });

  it('sin rama usa la por defecto; la carpeta raíz trae su README', async () => {
    const tree = await x().tree({ mirror: 'proyecto' });
    assert.equal(tree.ref, 'main');
    assert.equal(tree.commit, SHA_A);
    assert.deepEqual(tree.entries.map((e) => e.name), ['src', 'README.md']);
    assert.equal(tree.readme?.text, '# Hola');
    const sub = await x().tree({ mirror: 'proyecto', ref: 'main', path: '/src/' });
    assert.equal(sub.path, 'src', 'sin barras sobrantes');
    assert.equal(sub.readme, null);
  });

  it('historia por páginas y filtrada por ruta', async () => {
    await x().log({ mirror: 'proyecto', skip: 30, path: 'src' });
    await x().log({ mirror: 'proyecto', skip: -5 });
    await x().log({ mirror: 'proyecto', skip: Number.NaN });
    assert.deepEqual(t.browser.calls.filter((c) => c.startsWith('log')), ['log:30:30:src', 'log:0:30:', 'log:0:30:']);
  });

  it('un archivo, un commit y la descarga', async () => {
    assert.equal((await x().file({ mirror: 'proyecto', path: 'src/app.ts' })).text, 'x()');
    assert.equal((await x().commit({ mirror: 'proyecto', sha: SHA_A })).files[0]!.status, 'A');
    const raw = await x().raw({ mirror: 'proyecto', path: 'README.md' });
    assert.equal(raw.name, 'README.md');
    assert.equal(raw.size, 6);
  });

  it('rechaza rutas que salen del repositorio o con caracteres raros, sin preguntar al adaptador', async () => {
    for (const path of ['..', 'a/../b', './a', 'a//b', 'a\\b', 'a\nb', 'a\u0000b', 'x'.repeat(5000)]) {
      t.browser.calls.length = 0;
      await assert.rejects(x().tree({ mirror: 'proyecto', path }), kind('validation'), JSON.stringify(path));
      assert.ok(!t.browser.calls.some((c) => c.startsWith('tree')), JSON.stringify(path));
    }
    assert.equal(validPath('/a/b/'), 'a/b');
    assert.equal(validPath(''), '');
    assert.equal(validPath('carpeta con espacios/ñandú.txt'), 'carpeta con espacios/ñandú.txt');
  });

  it('rechaza ramas que parecen opciones de git y commits que no son hexadecimales', async () => {
    for (const ref of ['--output=/tmp/x', '-n', 'main..otra', 'HEAD@{1}', 'a b']) {
      t.browser.calls.length = 0;
      await assert.rejects(x().log({ mirror: 'proyecto', ref }), kind('validation'), ref);
      assert.deepEqual(t.browser.calls, [], ref);
    }
    for (const sha of ['--all', 'HEAD', 'zzzz', 'abc', '']) await assert.rejects(x().commit({ mirror: 'proyecto', sha }), kind('validation'), sha);
  });

  it('lo que no existe es "no encontrado"', async () => {
    await assert.rejects(x().tree({ mirror: 'proyecto', ref: 'otra' }), kind('not_found'));
    await assert.rejects(x().tree({ mirror: 'proyecto', path: 'nada' }), kind('not_found'));
    await assert.rejects(x().file({ mirror: 'proyecto', path: 'nada.txt' }), kind('not_found'));
    await assert.rejects(x().file({ mirror: 'proyecto', path: '' }), kind('validation'));
    await assert.rejects(x().commit({ mirror: 'proyecto', sha: 'b'.repeat(40) }), kind('not_found'));
    await assert.rejects(x().refs({ mirror: 'nada' }), kind('not_found'));
  });
});
