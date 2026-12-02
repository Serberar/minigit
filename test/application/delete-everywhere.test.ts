import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { createTestApp, SHA_A, TARGETS } from '../support/fakes.ts';

// Borrar de verdad en los servicios (y en Minigit), con la clave para borrar.
describe('borrar en todas partes', () => {
  let t: ReturnType<typeof createTestApp>;
  const del = (items: { mirror?: string; platform?: string; remote?: string }[], key = 'abuela-1932') => t.app.deleteEverywhere.execute({ key, items });

  beforeEach(async () => {
    t = createTestApp();
    await t.app.registerMirror.execute({ name: 'proyecto', targets: TARGETS });
    t.repositories.heads.set('main', SHA_A);
  });

  it('sin clave puesta no borra nada; la clave se pone una vez y para cambiarla hace falta la de ahora', async () => {
    assert.deepEqual(await t.app.deleteEverywhere.keyStatus(), { set: false });
    await assert.rejects(del([{ mirror: 'proyecto' }]), /Primero pon una clave/);
    await assert.rejects(t.app.deleteEverywhere.setKey({ key: 'corta' }), /al menos 6/);
    await t.app.deleteEverywhere.setKey({ key: 'abuela-1932' });
    assert.deepEqual(await t.app.deleteEverywhere.keyStatus(), { set: true });
    await assert.rejects(t.app.deleteEverywhere.setKey({ key: 'otra-clave' }), /La clave de ahora no es correcta/);
    await t.app.deleteEverywhere.setKey({ key: 'otra-clave', current: 'abuela-1932' });
    assert.equal(t.keys.key, 'otra-clave');
    assert.deepEqual(t.api.calls.filter((c) => c.startsWith('delete:')), []);
  });

  it('con la clave buena borra el proyecto en cada servicio y después en Minigit, y lo apunta', async () => {
    await t.app.deleteEverywhere.setKey({ key: 'abuela-1932' });
    await assert.rejects(del([{ mirror: 'proyecto' }], 'mal'), /no es correcta/);
    assert.ok(await t.catalog.get('proyecto' as never), 'con la clave mala no se toca');
    t.api.missing.add(TARGETS[2]!.remote);
    const r = await del([{ mirror: 'proyecto' }]);
    assert.deepEqual(r.results[0]!.deleted, true);
    assert.deepEqual(r.results[0]!.outcomes.map((o) => [o.label, o.result, o.detail]), [
      ['UNO', 'ok', 'Borrado'],
      ['DOS', 'ok', 'Borrado'],
      ['TRES', 'ok', 'Ya no estaba'],
      ['Minigit', 'ok', 'Borrado'],
    ]);
    assert.equal(await t.catalog.get('proyecto' as never), null);
    const last = t.activity.entries.at(-1)!;
    assert.deepEqual([last.summary, last.result], ['proyecto borrado en UNO, DOS, TRES', 'ok']);
  });

  it('se para en el primer servicio que falla y el proyecto sigue en Minigit', async () => {
    await t.app.deleteEverywhere.setKey({ key: 'abuela-1932' });
    t.api.failing.add('dos');
    const r = await del([{ mirror: 'proyecto' }]);
    assert.equal(r.results[0]!.deleted, false);
    assert.deepEqual(r.results[0]!.outcomes.map((o) => [o.platform, o.result]), [
      ['uno', 'ok'],
      ['dos', 'failed'],
      ['tres', 'rejected'],
    ]);
    assert.ok(!t.api.calls.includes(`delete:tres:${TARGETS[2]!.remote}`));
    assert.ok(await t.catalog.get('proyecto' as never));
    assert.equal(t.activity.entries.at(-1)!.result, 'warn');
    // Al repetirlo, lo ya borrado cuenta como hecho.
    t.api.failing.delete('dos');
    const again = await del([{ mirror: 'proyecto' }]);
    assert.equal(again.results[0]!.deleted, true);
    assert.equal(again.results[0]!.outcomes[0]!.detail, 'Ya no estaba');
  });

  it('un repositorio suelto se borra solo en su cuenta; uno de un proyecto, no', async () => {
    await t.app.deleteEverywhere.setKey({ key: 'abuela-1932' });
    const r = await del([{ platform: 'uno', remote: 'https://uno.example/u/viejo.git' }]);
    assert.deepEqual([r.results[0]!.name, r.results[0]!.deleted], ['viejo', true]);
    await assert.rejects(del([{ platform: 'uno', remote: 'https://dos.example/u/viejo.git' }]), /no es de esa cuenta/);
    await assert.rejects(del([{ platform: 'uno', remote: TARGETS[0]!.remote }]), /parte del proyecto proyecto/);
  });

  it('tras cinco claves equivocadas no deja probar durante un rato', async () => {
    await t.app.deleteEverywhere.setKey({ key: 'abuela-1932' });
    for (let i = 0; i < 5; i++) await assert.rejects(del([{ mirror: 'proyecto' }], `mal-${i}`), /no es correcta/);
    await assert.rejects(del([{ mirror: 'proyecto' }]), /Demasiados intentos/);
    t.clock.current = new Date(t.clock.current.getTime() + 6 * 60_000);
    assert.equal((await del([{ mirror: 'proyecto' }])).results[0]!.deleted, true);
  });
});
