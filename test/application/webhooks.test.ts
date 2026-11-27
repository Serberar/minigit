import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { createTestApp, SHA_A, SHA_B, SHA_C, TARGETS } from '../support/fakes.ts';

const SHA_D = 'd'.repeat(40);
const kind = (k: string) => (e: unknown) => (e as { kind?: string }).kind === k;

// Cambios hechos directamente en una plataforma, que avisa a Minigit con un webhook.
describe('avisos de las plataformas', () => {
  let t: ReturnType<typeof createTestApp>;

  const notice = (platform: string, event: unknown, secret = `secreto-proyecto-${platform}`) =>
    t.app.receiveWebhook.execute({ mirror: 'proyecto', platform, headers: { 'x-firma': secret }, body: JSON.stringify(event) });
  const branchEvent = (branch: string, commit: string | null) => ({ kind: 'branch', branch, commit });
  const status = async (branch = 'main') =>
    (await t.app.getMirror.execute({ name: 'proyecto' })).branches.find((b) => b.branch === branch);

  // Minigit y las tres plataformas en A, sincronizado.
  beforeEach(async () => {
    t = createTestApp();
    await t.app.registerMirror.execute({ name: 'proyecto', targets: TARGETS });
    t.repositories.heads.set('main', SHA_A);
    await t.app.pushChange.execute({ mirror: 'proyecto', branch: 'main', commit: SHA_A });
    t.git.calls.length = 0;
  });

  it('un avance hecho en una plataforma se adopta y se replica en las demás', async () => {
    t.repositories.parents.set(SHA_B, SHA_A);
    t.git.platformHeads.set('uno/main', SHA_B);
    const r = await notice('uno', branchEvent('main', SHA_B));
    assert.equal(r.status, 'accepted');
    await t.receiveWebhook.whenIdle();

    assert.equal(t.repositories.heads.get('main'), SHA_B, 'Minigit avanza');
    assert.deepEqual(t.git.calls.map((c) => `${c.op}:${c.platform}`), ['fetch:uno', 'push:uno', 'push:dos', 'push:tres']);
    const b = await status();
    assert.equal(b?.status, 'in_sync');
    assert.equal(b?.base, SHA_B);
  });

  it('no hace nada si el aviso es del commit que ya es la referencia común (sin bucles)', async () => {
    const r = await notice('dos', branchEvent('main', SHA_A));
    assert.equal(r.status, 'ignored');
    await t.receiveWebhook.whenIdle();
    assert.equal(t.git.calls.length, 0);
  });

  it('si la plataforma tiene otra historia, marca divergencia y no cambia nada', async () => {
    t.repositories.parents.set(SHA_C, SHA_D);
    t.git.platformHeads.set('uno/main', SHA_C);
    t.git.next['uno'] = 'rejected';
    await notice('uno', branchEvent('main', SHA_C));
    await t.receiveWebhook.whenIdle();

    assert.equal(t.repositories.heads.get('main'), SHA_A, 'Minigit no adopta otra historia');
    const b = await status();
    assert.equal(b?.status, 'diverged');
    assert.deepEqual(b?.pending?.failed, ['uno']);
    assert.ok(t.git.calls.every((c) => c.op === 'fetch' || c.commit === SHA_A), 'solo se envía lo que tiene Minigit');
  });

  it('si la plataforma va por detrás, se le envía lo de Minigit', async () => {
    t.repositories.parents.set(SHA_A, SHA_D);
    t.git.platformHeads.set('dos/main', SHA_D);
    await notice('dos', branchEvent('main', SHA_D));
    await t.receiveWebhook.whenIdle();
    assert.equal(t.repositories.heads.get('main'), SHA_A);
    assert.ok(t.git.calls.some((c) => c.op === 'push' && c.platform === 'dos' && c.commit === SHA_A));
  });

  it('una rama nueva creada en una plataforma llega a Minigit y a las demás', async () => {
    t.git.platformHeads.set('tres/nueva', SHA_C);
    await notice('tres', branchEvent('nueva', SHA_C));
    await t.receiveWebhook.whenIdle();
    assert.equal(t.repositories.heads.get('nueva'), SHA_C);
    assert.equal((await status('nueva'))?.status, 'in_sync');
  });

  it('si un push a Minigit llega a la vez, no se pisa', async () => {
    t.repositories.parents.set(SHA_B, SHA_A);
    t.git.platformHeads.set('uno/main', SHA_B);
    // Mientras se trae la rama, alguien hace push a Minigit de otro commit (C, que no desciende de B).
    const advance = t.repositories.advanceBranch.bind(t.repositories);
    let first = true;
    t.repositories.advanceBranch = async (name, branch, to, from) => {
      if (first) {
        first = false;
        t.repositories.heads.set('main', SHA_C);
        t.repositories.parents.set(SHA_C, SHA_A);
      }
      return advance(name, branch, to, from);
    };
    await notice('uno', branchEvent('main', SHA_B));
    await t.receiveWebhook.whenIdle();
    assert.equal(t.repositories.heads.get('main'), SHA_C, 'el push a Minigit se conserva');
  });

  it('borrados, pruebas y eventos que no interesan se ignoran', async () => {
    assert.equal((await notice('uno', branchEvent('main', null))).status, 'ignored');
    assert.equal((await notice('uno', { kind: 'ping' })).status, 'ignored');
    assert.equal((await notice('uno', { kind: 'ignored', reason: 'x' })).status, 'ignored');
    assert.equal((await notice('uno', branchEvent('a..b', SHA_B))).status, 'ignored');
    await t.receiveWebhook.whenIdle();
    assert.equal(t.git.calls.length, 0);
  });

  it('rechaza avisos con firma falsa, de espejos o plataformas que no existen', async () => {
    await assert.rejects(notice('uno', branchEvent('main', SHA_B), 'falso'), kind('unauthorized'));
    await assert.rejects(
      t.app.receiveWebhook.execute({ mirror: 'otro', platform: 'uno', headers: {}, body: '{}' }),
      kind('not_found'),
    );
    await assert.rejects(
      t.app.receiveWebhook.execute({ mirror: 'proyecto', platform: 'cuatro', headers: {}, body: '{}' }),
      kind('not_found'),
    );
  });

  it('si no se puede traer el cambio, avisa', async () => {
    t.git.nextFetch['uno'] = 'failed';
    await notice('uno', branchEvent('main', SHA_B));
    await t.receiveWebhook.whenIdle();
    assert.equal(t.notifier.incidents.length, 1);
    assert.match(t.notifier.incidents[0]?.title ?? '', /No se pudo traer main de UNO/);
  });

  it('las etiquetas nuevas de una plataforma se traen y se reenvían a todas', async () => {
    const r = await notice('dos', { kind: 'tag' });
    assert.equal(r.status, 'accepted');
    await t.receiveWebhook.whenIdle();
    assert.deepEqual(t.git.calls.map((c) => `${c.op}:${c.platform}`), ['fetch:dos', 'tags:uno', 'tags:dos', 'tags:tres']);
  });

  it('da la dirección y el secreto del webhook de cada plataforma', async () => {
    const hooks = await t.app.getWebhooks.execute({ mirror: 'proyecto' });
    assert.deepEqual(hooks[0], {
      platform: 'uno',
      label: 'UNO',
      url: 'https://minigit.example/webhooks/proyecto/uno',
      secret: 'secreto-proyecto-uno',
    });
  });
});
