import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { ActivityNotifier } from '../../src/application/activity.ts';
import { mirrorName } from '../../src/domain/values.ts';
import { createTestApp, SHA_A, SHA_B, TARGETS } from '../support/fakes.ts';

const kind = (k: string) => (e: unknown) => (e as { kind?: string }).kind === k;

// Actividad: lo que se hace se apunta, y se ve junto con el historial de réplicas.
describe('actividad', () => {
  let t: ReturnType<typeof createTestApp>;
  const later = () => {
    t.clock.current = new Date(t.clock.current.getTime() + 60_000);
  };

  beforeEach(async () => {
    t = createTestApp();
    await t.app.registerMirror.execute({ name: 'proyecto', targets: TARGETS });
  });

  it('apunta las acciones que cambian algo, con su resultado', async () => {
    later();
    await t.app.issues.create({ mirror: 'proyecto', platform: 'dos', title: 'Fallo', body: '' });
    later();
    t.api.failing.add('tres');
    await t.app.collaborators.invite({ mirror: 'proyecto', permission: 'write', people: [{ platform: 'uno', login: 'ana' }, { platform: 'tres', login: 'ana' }] });
    const entries = t.activity.entries.map((e) => [e.kind, e.mirror, e.summary, e.result]);
    assert.deepEqual(entries, [
      ['mirror', 'proyecto', 'Espejo proyecto creado con UNO, DOS, TRES', 'ok'],
      ['issue', 'proyecto', 'Issue #1 creada en DOS: Fallo', 'ok'],
      ['people', 'proyecto', 'ana invitado con permiso de escritura', 'warn'],
    ]);
    assert.deepEqual(t.activity.entries[2]!.details, ['TRES: sin permiso']);
  });

  it('lo que falla del todo no se apunta como hecho', async () => {
    await assert.rejects(t.app.issues.create({ mirror: 'proyecto', platform: 'dos', title: '', body: '' }), kind('validation'));
    assert.equal(t.activity.entries.length, 1, 'solo el alta del espejo');
  });

  it('junta el registro y el historial de réplicas, del más reciente al más antiguo, con filtros', async () => {
    later();
    t.repositories.heads.set('main', SHA_A);
    await t.app.pushChange.execute({ mirror: 'proyecto', branch: 'main', commit: SHA_A });
    later();
    t.repositories.parents.set(SHA_B, SHA_A);
    t.repositories.heads.set('main', SHA_B);
    t.git.next['dos'] = 'failed';
    await t.app.pushChange.execute({ mirror: 'proyecto', branch: 'main', commit: SHA_B });
    later();
    await new ActivityNotifier(t.activity, t.clock).incident({ mirror: mirrorName('proyecto'), title: 'No se pudo procesar un aviso', detail: 'detalle' });

    const all = await t.app.listActivity.execute({});
    assert.deepEqual(all.items.map((i) => [i.kind, i.result]), [
      ['incident', 'error'],
      ['replication', 'warn'],
      ['replication', 'ok'],
      ['mirror', 'ok'],
    ]);
    assert.equal(all.items[1]!.summary, `Push replicado de main (${SHA_B.slice(0, 7)})`);
    assert.deepEqual(all.items[1]!.details, ['DOS: detalle failed']);
    assert.deepEqual((await t.app.listActivity.execute({ kind: 'replication' })).items.length, 2);
    assert.deepEqual((await t.app.listActivity.execute({ kind: 'incident' })).items.map((i) => i.summary), ['No se pudo procesar un aviso']);
    assert.deepEqual((await t.app.listActivity.execute({ mirror: 'otro' })).items, []);
  });

  it('por páginas: "next" da dónde seguir', async () => {
    for (let i = 0; i < 5; i++) {
      later();
      await t.app.issues.create({ mirror: 'proyecto', platform: 'uno', title: `I${i}`, body: '' });
    }
    const first = await t.app.listActivity.execute({ limit: 2 });
    assert.deepEqual(first.items.map((i) => i.summary.split(': ')[1]), ['I4', 'I3']);
    assert.equal(first.more, true);
    const second = await t.app.listActivity.execute({ limit: 2, before: first.next! });
    assert.deepEqual(second.items.map((i) => i.summary.split(': ')[1]), ['I2', 'I1']);
  });

  it('rechaza tipos y fechas raros', async () => {
    await assert.rejects(t.app.listActivity.execute({ kind: 'todo' }), kind('validation'));
    await assert.rejects(t.app.listActivity.execute({ before: 'ayer' }), kind('validation'));
    await assert.rejects(t.app.listActivity.execute({ mirror: '../x' }), kind('validation'));
  });
});
