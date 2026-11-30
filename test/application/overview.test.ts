import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { createTestApp, SHA_A, SHA_B, SHA_C, TARGETS } from '../support/fakes.ts';

// El resumen del panel.
describe('resumen de todos los espejos', () => {
  let t: ReturnType<typeof createTestApp>;
  const minute = 60_000;

  beforeEach(async () => {
    t = createTestApp();
    await t.app.registerMirror.execute({ name: 'proyecto', targets: TARGETS });
    await t.app.registerMirror.execute({ name: 'otro', targets: TARGETS.map((x) => ({ ...x, remote: x.remote.replace('proyecto', 'otro') })) });
  });

  it('sin nada replicado, todo a cero', async () => {
    const o = await t.app.getOverview.execute();
    assert.equal(o.mirrors, 2);
    assert.deepEqual(o.branches, { in_sync: 0, pending: 0, diverged: 0, outdated: 0 });
    assert.deepEqual(o.attention, []);
    assert.deepEqual(o.recent, []);
    assert.equal(o.reconcile, null);
    assert.deepEqual(o.connectors, { total: 3, configured: 3 });
  });

  it('cuenta los estados, ordena lo que necesita atención y da los últimos movimientos', async () => {
    // main sincronizada; tema pendiente en dos; fix en divergencia en uno.
    t.repositories.heads.set('main', SHA_A);
    await t.app.pushChange.execute({ mirror: 'proyecto', branch: 'main', commit: SHA_A });
    t.clock.current = new Date(t.clock.current.getTime() + minute);
    t.repositories.heads.set('tema', SHA_B);
    t.git.next['dos'] = 'failed';
    await t.app.pushChange.execute({ mirror: 'proyecto', branch: 'tema', commit: SHA_B });
    delete t.git.next['dos'];
    t.clock.current = new Date(t.clock.current.getTime() + minute);
    t.repositories.heads.set('fix', SHA_C);
    t.git.next['uno'] = 'rejected';
    await t.app.pushChange.execute({ mirror: 'otro', branch: 'fix', commit: SHA_C });

    const o = await t.app.getOverview.execute();
    assert.deepEqual(o.branches, { in_sync: 1, pending: 1, diverged: 1, outdated: 0 });
    assert.deepEqual(
      o.attention.map((a) => [a.mirror, a.branch, a.status, a.failed]),
      [
        ['otro', 'fix', 'diverged', ['UNO']],
        ['proyecto', 'tema', 'pending', ['DOS']],
      ],
    );
    assert.equal(o.attention[0]!.since, new Date(t.clock.current).toISOString());
    assert.deepEqual(
      o.recent.map((e) => [e.mirror, e.branch, e.status]),
      [
        ['otro', 'fix', 'diverged'],
        ['proyecto', 'tema', 'pending'],
        ['proyecto', 'main', 'in_sync'],
      ],
      'del más reciente al más antiguo',
    );
    assert.equal(o.recent[0]!.outcomes[0]!.label, 'UNO');
  });

  it('una rama con commits sin replicar también necesita atención', async () => {
    t.repositories.heads.set('nueva', SHA_A);
    t.repositories.branches = [{ branch: 'nueva', commit: SHA_A }] as never;
    const o = await t.app.getOverview.execute();
    assert.equal(o.branches.outdated, 2, 'en los dos espejos (el doble comparte las ramas)');
    assert.ok(o.attention.every((a) => a.outdated && a.since === null));
  });

  it('da la última puesta al día', async () => {
    await t.app.reconcile.execute({ pollPlatforms: true });
    const o = await t.app.getOverview.execute();
    assert.deepEqual(o.reconcile, { retried: 0, synced: 0, pulled: 0, errors: [], at: t.clock.current.toISOString(), pollPlatforms: true });
  });
});
