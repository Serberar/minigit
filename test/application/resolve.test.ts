import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { createTestApp, SHA_A, SHA_B, SHA_C, TARGETS } from '../support/fakes.ts';

const SHA_D = 'd'.repeat(40);
const kind = (k: string) => (e: unknown) => (e as { kind?: string }).kind === k;

// Resolver una divergencia con dobles: vista previa de lo que se pierde y resolución confirmada.
describe('resolver divergencias', () => {
  let t: ReturnType<typeof createTestApp>;
  const preview = (branch = 'main') => t.app.previewResolution.execute({ mirror: 'proyecto', branch });
  const resolve = (keep: string, confirm: string, branch = 'main') => t.app.resolveDivergence.execute({ mirror: 'proyecto', branch, keep, confirm });
  const status = async (branch = 'main') =>
    (await t.app.getMirror.execute({ name: 'proyecto' })).branches.find((b) => b.branch === branch);
  const pushes = () => t.git.calls.filter((c) => c.op === 'push').map((c) => `${c.platform}:${c.commit?.[0]}:${c.lease === undefined ? '' : (c.lease?.[0] ?? 'null')}`);

  // Todo en A. Minigit avanza a B; "uno" tiene C (otra historia sobre A): divergencia.
  beforeEach(async () => {
    t = createTestApp();
    await t.app.registerMirror.execute({ name: 'proyecto', targets: TARGETS });
    t.repositories.heads.set('main', SHA_A);
    await t.app.pushChange.execute({ mirror: 'proyecto', branch: 'main', commit: SHA_A });
    t.repositories.parents.set(SHA_B, SHA_A);
    t.repositories.parents.set(SHA_C, SHA_A);
    t.repositories.heads.set('main', SHA_B);
    t.git.platformHeads.set('uno/main', SHA_C);
    t.git.next['uno'] = 'rejected';
    await t.app.pushChange.execute({ mirror: 'proyecto', branch: 'main', commit: SHA_B });
    delete t.git.next['uno'];
    assert.equal((await status())?.status, 'diverged');
    t.git.calls.length = 0;
  });

  it('la vista previa dice dónde está cada uno y qué se pierde con cada opción, sin cambiar nada', async () => {
    const p = await preview();
    assert.deepEqual(p.heads.map((h) => [h.where, h.commit]), [['minigit', SHA_B], ['uno', SHA_C], ['dos', SHA_B], ['tres', SHA_B]]);
    assert.deepEqual(p.options.map((o) => [o.keep, o.commit]), [['minigit', SHA_B], ['uno', SHA_C]], 'dos y tres son la misma opción que Minigit');

    const [mine, theirs] = p.options;
    assert.deepEqual(mine!.losses.map((l) => [l.where, l.total, l.commits.map((c) => c.sha)]), [['uno', 1, [SHA_C]]]);
    assert.deepEqual(theirs!.losses.map((l) => [l.where, l.total]), [['minigit', 1], ['dos', 1], ['tres', 1]]);
    assert.equal(p.confirm, `minigit:${SHA_B},uno:${SHA_C},dos:${SHA_B},tres:${SHA_B}`);

    assert.deepEqual(pushes(), [], 'no envía nada');
    assert.equal(t.repositories.heads.get('main'), SHA_B);
  });

  it('quedarse con Minigit sustituye la rama solo en la plataforma distinta, con lease', async () => {
    const p = await preview();
    const r = await resolve('minigit', p.confirm);
    assert.equal(r.status, 'in_sync');
    assert.equal(r.base, SHA_B);
    assert.deepEqual(pushes(), ['uno:b:c']);
    assert.equal(t.git.platformHeads.get('uno/main'), SHA_B);
    const b = await status();
    assert.equal(b?.status, 'in_sync');
    assert.equal(b?.history[0]?.kind, 'resolution');
  });

  it('quedarse con una plataforma mueve Minigit y sustituye la rama en las demás', async () => {
    const p = await preview();
    const r = await resolve('uno', p.confirm);
    assert.equal(r.status, 'in_sync');
    assert.equal(r.base, SHA_C);
    assert.equal(t.repositories.heads.get('main'), SHA_C, 'Minigit adopta la versión de uno');
    assert.deepEqual(pushes().sort(), ['dos:c:b', 'tres:c:b']);
    for (const p2 of ['uno', 'dos', 'tres']) assert.equal(t.git.platformHeads.get(`${p2}/main`), SHA_C);
  });

  it('si algo cambió desde la vista previa, no hace nada', async () => {
    const p = await preview();
    t.repositories.parents.set(SHA_D, SHA_C);
    t.git.platformHeads.set('uno/main', SHA_D);
    await assert.rejects(resolve('minigit', p.confirm), kind('conflict'));
    assert.deepEqual(pushes(), []);
    assert.equal((await status())?.status, 'diverged');
  });

  it('un push a Minigit en el último momento hace que no se toque nada', async () => {
    const p = await preview();
    t.repositories.advanceBranch = async () => false;
    await assert.rejects(resolve('uno', p.confirm), kind('conflict'));
    assert.deepEqual(pushes(), []);
  });

  it('si una plataforma cambia justo antes del envío, el lease lo rechaza y sigue en divergencia', async () => {
    const p = await preview();
    t.git.next['uno'] = 'rejected';
    const r = await resolve('minigit', p.confirm);
    assert.equal(r.status, 'diverged');
  });

  it('rechaza lo que no es una divergencia, opciones inventadas y confirmaciones vacías', async () => {
    const p = await preview();
    await assert.rejects(resolve('cuatro', p.confirm), kind('validation'));
    await assert.rejects(resolve('minigit', ''), kind('conflict'));
    await assert.rejects(preview('otra'), kind('conflict'));
    await assert.rejects(t.app.previewResolution.execute({ mirror: 'nada', branch: 'main' }), kind('not_found'));
    assert.deepEqual(pushes(), []);
  });

  it('una plataforma sin la rama no es una opción, pero recibe la versión elegida', async () => {
    t.git.platformHeads.delete('tres/main');
    const p = await preview();
    assert.equal(p.heads.find((h) => h.where === 'tres')?.commit, null);
    assert.ok(!p.options.some((o) => o.keep === 'tres'));
    await assert.rejects(resolve('tres', p.confirm), kind('validation'));
    const r = await resolve('minigit', p.confirm);
    assert.equal(r.status, 'in_sync');
    assert.ok(pushes().includes('tres:b:null'), 'se crea solo si sigue sin existir');
  });

  it('si no puede consultar una plataforma, no ofrece nada', async () => {
    t.git.nextFetch['dos'] = 'failed';
    await assert.rejects(preview(), kind('conflict'));
  });

  it('si una plataforma no responde al resolver, queda pendiente y el reintento usa lo confirmado', async () => {
    const p = await preview();
    t.git.next['dos'] = 'failed';
    const r = await resolve('uno', p.confirm);
    assert.equal(r.status, 'pending');
    const record = await t.records.get('proyecto' as never, 'main' as never);
    assert.deepEqual(record?.pending?.leases, { dos: SHA_B }, 'recuerda dónde estaba dos al confirmar');
    assert.deepEqual(record?.toSnapshot().pending?.leases, { dos: SHA_B }, 'y se guarda');

    t.git.calls.length = 0;
    delete t.git.next['dos'];
    const retried = await t.app.retryPending.execute({ mirror: 'proyecto', branch: 'main' });
    assert.deepEqual(pushes(), ['dos:c:b'], 'sustituye la rama solo si sigue en B');
    assert.equal(retried.status, 'in_sync');
    assert.equal(retried.base, SHA_C);
  });

  it('si la plataforma cambió antes del reintento, no se pisa: vuelve a divergencia', async () => {
    const p = await preview();
    t.git.next['dos'] = 'failed';
    await resolve('uno', p.confirm);
    delete t.git.next['dos'];
    t.git.platformHeads.set('dos/main', SHA_D);
    const retried = await t.app.retryPending.execute({ mirror: 'proyecto', branch: 'main' });
    assert.equal(retried.status, 'diverged');
    assert.equal(t.git.platformHeads.get('dos/main'), SHA_D, 'lo nuevo de dos sigue ahí');
  });
});
