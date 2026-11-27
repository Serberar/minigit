import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { createTestApp, SHA_A, SHA_B, SHA_C, TARGETS } from '../support/fakes.ts';

const kind = (k: string) => (e: unknown) => (e as { kind?: string }).kind === k;

// Borrar ramas y etiquetas en todas partes, con dobles.
describe('borrar ramas y etiquetas', () => {
  let t: ReturnType<typeof createTestApp>;
  const preview = (k: 'branch' | 'tag', name: string) => t.app.previewRefDeletion.execute({ mirror: 'proyecto', kind: k, name });
  const remove = (k: 'branch' | 'tag', name: string, confirm: string) => t.app.deleteRef.execute({ mirror: 'proyecto', kind: k, name, confirm });

  // main y tema en A en todas partes; la etiqueta v1 en B en todas partes.
  beforeEach(async () => {
    t = createTestApp();
    await t.app.registerMirror.execute({ name: 'proyecto', targets: TARGETS });
    for (const b of ['main', 'tema']) {
      t.repositories.heads.set(b, SHA_A);
      await t.app.pushChange.execute({ mirror: 'proyecto', branch: b, commit: SHA_A });
    }
    t.repositories.tags.set('v1', SHA_B);
    for (const p of ['uno', 'dos', 'tres']) t.git.platformTags.set(`${p}/v1`, SHA_B);
    t.git.calls.length = 0;
  });

  it('la vista previa dice dónde está y no borra nada', async () => {
    const p = await preview('branch', 'tema');
    assert.deepEqual(p.places.map((x) => [x.where, x.commit]), [['minigit', SHA_A], ['uno', SHA_A], ['dos', SHA_A], ['tres', SHA_A]]);
    assert.match(p.confirm, /^branch:tema\|/);
    assert.deepEqual(t.git.deletes, []);
    assert.equal(t.repositories.heads.get('tema'), SHA_A);
  });

  it('borra una rama en todas las plataformas, en Minigit y su estado', async () => {
    const p = await preview('branch', 'tema');
    const r = await remove('branch', 'tema', p.confirm);
    assert.equal(r.deleted, true);
    assert.equal(r.note, null);
    assert.deepEqual(t.git.deletes.sort(), ['dos:refs/heads/tema', 'tres:refs/heads/tema', 'uno:refs/heads/tema']);
    assert.equal(t.repositories.heads.has('tema'), false);
    assert.equal(await t.records.get('proyecto' as never, 'tema' as never), null);
    assert.ok(!(await t.app.getMirror.execute({ name: 'proyecto' })).branches.some((b) => b.branch === 'tema'));
  });

  it('borra una etiqueta en todas partes', async () => {
    const p = await preview('tag', 'v1');
    const r = await remove('tag', 'v1', p.confirm);
    assert.equal(r.deleted, true);
    assert.deepEqual(t.git.deletes.sort(), ['dos:refs/tags/v1', 'tres:refs/tags/v1', 'uno:refs/tags/v1']);
    assert.equal(t.repositories.tags.has('v1'), false);
  });

  it('no deja borrar la rama por defecto', async () => {
    await assert.rejects(preview('branch', 'main'), kind('validation'));
    await assert.rejects(remove('branch', 'main', 'x'), kind('validation'));
    assert.deepEqual(t.git.deletes, []);
  });

  it('si algo cambió desde la vista previa, no borra nada', async () => {
    const p = await preview('branch', 'tema');
    t.git.platformHeads.set('dos/tema', SHA_C);
    await assert.rejects(remove('branch', 'tema', p.confirm), kind('conflict'));
    assert.deepEqual(t.git.deletes, []);
    assert.equal(t.repositories.heads.get('tema'), SHA_A);
  });

  it('si una plataforma falla, Minigit la conserva y se puede repetir', async () => {
    const p = await preview('branch', 'tema');
    t.git.next['dos'] = 'failed';
    const r = await remove('branch', 'tema', p.confirm);
    assert.equal(r.deleted, false);
    assert.match(r.note ?? '', /dos/i);
    assert.equal(t.repositories.heads.get('tema'), SHA_A, 'Minigit la conserva');
    assert.ok(await t.records.get('proyecto' as never, 'tema' as never), 'y su estado');

    delete t.git.next['dos'];
    const again = await preview('branch', 'tema');
    assert.deepEqual(again.places.map((x) => x.commit), [SHA_A, null, SHA_A, null]);
    const r2 = await remove('branch', 'tema', again.confirm);
    assert.equal(r2.deleted, true);
    assert.equal(r2.outcomes.find((o) => o.platform === 'uno')?.detail, 'No estaba.');
  });

  it('un push a Minigit en el último momento conserva la rama', async () => {
    const p = await preview('branch', 'tema');
    t.repositories.deleteRef = async () => false;
    const r = await remove('branch', 'tema', p.confirm);
    assert.equal(r.deleted, false);
    assert.match(r.note ?? '', /push/);
    assert.ok(await t.records.get('proyecto' as never, 'tema' as never));
  });

  it('borra lo que solo existe en una plataforma', async () => {
    t.git.platformHeads.set('tres/solo-alli', SHA_C);
    const p = await preview('branch', 'solo-alli');
    assert.deepEqual(p.places.map((x) => x.commit), [null, null, null, SHA_C]);
    const r = await remove('branch', 'solo-alli', p.confirm);
    assert.equal(r.deleted, true);
    assert.deepEqual(t.git.deletes, ['tres:refs/heads/solo-alli']);
  });

  it('rechaza lo que no existe, nombres no válidos y plataformas que no responden', async () => {
    await assert.rejects(preview('branch', 'nada'), kind('not_found'));
    await assert.rejects(preview('tag', 'v..1'), kind('validation'));
    await assert.rejects(preview('branch', 'mal‮nombre'), kind('validation'));
    t.git.nextFetch['uno'] = 'failed';
    await assert.rejects(preview('tag', 'v1'), kind('conflict'));
    await assert.rejects(t.app.previewRefDeletion.execute({ mirror: 'nada', kind: 'tag', name: 'v1' }), kind('not_found'));
  });
});
