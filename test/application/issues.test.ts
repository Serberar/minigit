import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { createTestApp, TARGETS } from '../support/fakes.ts';

const kind = (k: string) => (e: unknown) => (e as { kind?: string }).kind === k;

// Issues y pull requests de cada plataforma, con dobles.
describe('issues y pull requests', () => {
  let t: ReturnType<typeof createTestApp>;
  const x = () => t.app.issues;

  beforeEach(async () => {
    t = createTestApp();
    await t.app.registerMirror.execute({ name: 'proyecto', targets: TARGETS });
  });

  it('crea, lista, cierra y reabre issues en la plataforma elegida', async () => {
    const created = await x().create({ mirror: 'proyecto', platform: 'dos', title: '  Falla\nel  botón ', body: 'Pasos' });
    assert.equal(created.title, 'Falla el botón');
    const open = await x().issues({ mirror: 'proyecto', state: 'open' });
    assert.deepEqual(open.platforms.map((p) => [p.platform, p.items.map((i) => i.title)]), [['uno', []], ['dos', ['Falla el botón']], ['tres', []]]);
    await x().setState({ mirror: 'proyecto', platform: 'dos', number: created.number, state: 'closed' });
    assert.equal((await x().issues({ mirror: 'proyecto', state: 'closed' })).platforms[1]!.items.length, 1);
    await x().setState({ mirror: 'proyecto', platform: 'dos', number: created.number, state: 'open' });
    assert.equal((await x().issues({ mirror: 'proyecto', state: 'open' })).platforms[1]!.items.length, 1);
  });

  it('las pull requests cerradas incluyen las fusionadas; una plataforma que falla no impide las demás', async () => {
    const pr = (number: number, state: 'open' | 'closed' | 'merged') => ({ number, title: `pr ${number}`, author: 'a', state, draft: false, source: 'tema', target: 'main', createdAt: 'd', webUrl: 'javascript:alert(1)' });
    t.api.pulls['uno'] = [pr(1, 'open'), pr(2, 'merged'), pr(3, 'closed')];
    t.api.failing.add('dos');
    const closed = await x().pullRequests({ mirror: 'proyecto', state: 'closed' });
    assert.deepEqual(closed.platforms[0]!.items.map((p) => [p.number, p.state]), [[2, 'merged'], [3, 'closed']]);
    assert.equal(closed.platforms[0]!.items[0]!.webUrl, '', 'solo direcciones https');
    assert.equal(closed.platforms[1]!.error, 'sin permiso');
  });

  it('rechaza títulos vacíos, estados y números raros, y plataformas ajenas', async () => {
    await assert.rejects(x().create({ mirror: 'proyecto', platform: 'uno', title: '   ', body: '' }), kind('validation'));
    await assert.rejects(x().create({ mirror: 'proyecto', platform: 'cuatro', title: 't', body: '' }), kind('validation'));
    await assert.rejects(x().create({ mirror: 'proyecto', platform: 'uno', title: 't', body: 'x'.repeat(70_000) }), kind('validation'));
    await assert.rejects(x().issues({ mirror: 'proyecto', state: 'all' }), kind('validation'));
    for (const number of [0, -1, 1.5, Number.NaN]) await assert.rejects(x().setState({ mirror: 'proyecto', platform: 'uno', number, state: 'closed' }), kind('validation'));
    await assert.rejects(x().setState({ mirror: 'proyecto', platform: 'uno', number: 99, state: 'closed' }), kind('conflict'));
  });
});
