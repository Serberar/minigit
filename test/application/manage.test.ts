import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { createTestApp, SHA_A, TARGETS } from '../support/fakes.ts';

const kind = (k: string) => (e: unknown) => (e as { kind?: string }).kind === k;
const TWO = TARGETS.slice(0, 2);

describe('gestión de espejos', () => {
  let t: ReturnType<typeof createTestApp>;

  // "proyecto" con UNO y DOS, y main sincronizada en A.
  beforeEach(async () => {
    t = createTestApp();
    await t.app.registerMirror.execute({ name: 'proyecto', targets: TWO });
    t.repositories.heads.set('main', SHA_A);
    t.repositories.branches = [{ branch: 'main' as never, commit: SHA_A as never }];
    await t.app.pushChange.execute({ mirror: 'proyecto', branch: 'main', commit: SHA_A });
    t.git.calls.length = 0;
    t.api.calls.length = 0;
  });

  describe('editar', () => {
    it('añadir una plataforma reenvía las ramas a todas y crea su webhook', async () => {
      const r = await t.app.editMirror.execute({ mirror: 'proyecto', targets: TARGETS });
      assert.deepEqual(r.mirror.targets.map((x) => x.platform), ['uno', 'dos', 'tres']);
      assert.ok(t.git.calls.some((c) => c.platform === 'tres' && c.commit === SHA_A), 'la nueva recibe la rama');
      assert.deepEqual(r.branches.map((b) => [b.branch, b.status]), [['main', 'in_sync']]);
      assert.deepEqual(t.api.calls.map((c) => c.split(':')[0] + ':' + c.split(':')[1]), ['hook:tres']);
      assert.equal(r.mirror.branches[0]?.outdated, false);
    });

    it('quitar una plataforma: el estado deja de contar con ella y se quita su webhook', async () => {
      await t.app.editMirror.execute({ mirror: 'proyecto', targets: TARGETS });
      t.api.calls.length = 0;
      const r = await t.app.editMirror.execute({ mirror: 'proyecto', targets: [TARGETS[0]!, TARGETS[2]!] });
      assert.deepEqual(r.mirror.targets.map((x) => x.platform), ['uno', 'tres']);
      assert.deepEqual(r.mirror.branches[0]?.history[0]?.outcomes.map((o) => o.platform), ['uno', 'tres']);
      assert.deepEqual(t.api.calls.map((c) => c.split(':').slice(0, 2).join(':')), ['unhook:dos']);
    });

    it('cambiar la dirección de una plataforma quita el webhook viejo y pone el nuevo', async () => {
      const moved = [TWO[0]!, { platform: 'dos', remote: 'https://dos.example/otro/sitio.git' }];
      await t.app.editMirror.execute({ mirror: 'proyecto', targets: moved });
      assert.deepEqual(t.api.calls.map((c) => c.split(':').slice(0, 2).join(':')), ['unhook:dos', 'hook:dos']);
      assert.ok(t.git.calls.some((c) => c.remote === 'https://dos.example/otro/sitio.git'));
    });

    it('valida igual que al crear: plataformas, conectores y repositorios de otros espejos', async () => {
      await t.app.registerMirror.execute({ name: 'otro', targets: [{ platform: 'uno', remote: 'https://uno.example/x/y.git' }, { platform: 'dos', remote: 'https://dos.example/x/y.git' }] });
      await assert.rejects(t.app.editMirror.execute({ mirror: 'proyecto', targets: [TWO[0]!] }), kind('validation'));
      await assert.rejects(t.app.editMirror.execute({ mirror: 'proyecto', targets: [TWO[0]!, { platform: 'dos', remote: '/local' }] }), kind('validation'));
      await assert.rejects(t.app.editMirror.execute({ mirror: 'proyecto', targets: [TWO[0]!, { platform: 'dos', remote: 'https://dos.example/x/y.git' }] }), kind('conflict'));
      await assert.rejects(t.app.editMirror.execute({ mirror: 'nada', targets: TWO }), kind('not_found'));
      assert.deepEqual((await t.app.getMirror.execute({ name: 'proyecto' })).targets.map((x) => x.remote), TWO.map((x) => x.remote), 'no cambió nada');
    });
  });

  describe('renombrar', () => {
    it('mueve repositorio, estado, secretos y webhooks al nombre nuevo', async () => {
      const r = await t.app.renameMirror.execute({ mirror: 'proyecto', name: 'Nuevo' });
      assert.equal(r.mirror.name, 'nuevo');
      assert.deepEqual(t.repositories.renames, ['proyecto->nuevo']);
      assert.deepEqual(t.secrets.renamed, ['proyecto->nuevo']);
      assert.deepEqual(r.mirror.branches.map((b) => [b.branch, b.status, b.base]), [['main', 'in_sync', SHA_A]]);
      await assert.rejects(t.app.getMirror.execute({ name: 'proyecto' }), kind('not_found'));
      assert.ok(t.api.calls.includes('unhook:uno:https://minigit.example/webhooks/proyecto/uno'));
      assert.ok(t.api.calls.includes('hook:uno:https://minigit.example/webhooks/nuevo/uno:secreto-nuevo-uno'));
      assert.match(r.notes[0] ?? '', /git remote set-url minigit \/repos\/nuevo\.git/);
      assert.deepEqual(t.repositories.busy.at(-1), ['nuevo', null], 'vuelve a admitir push');
    });

    it('no pisa otro espejo ni acepta el mismo nombre', async () => {
      await t.app.registerMirror.execute({ name: 'otro', targets: [{ platform: 'uno', remote: 'https://uno.example/x/y.git' }, { platform: 'dos', remote: 'https://dos.example/x/y.git' }] });
      await assert.rejects(t.app.renameMirror.execute({ mirror: 'proyecto', name: 'OTRO' }), kind('conflict'));
      await assert.rejects(t.app.renameMirror.execute({ mirror: 'proyecto', name: 'proyecto' }), kind('validation'));
      await assert.rejects(t.app.renameMirror.execute({ mirror: 'proyecto', name: '../x' }), kind('validation'));
      assert.deepEqual(t.repositories.renames, []);
    });
  });

  describe('borrar', () => {
    it('exige escribir el nombre', async () => {
      await assert.rejects(t.app.deleteMirror.execute({ mirror: 'proyecto', confirm: 'si' }), kind('validation'));
      await assert.rejects(t.app.deleteMirror.execute({ mirror: 'proyecto', confirm: '' }), kind('validation'));
      assert.equal((await t.app.listMirrors.execute()).length, 1);
    });

    it('borra espejo, estado, secretos y repositorio local, y quita los webhooks; las plataformas no se tocan', async () => {
      const r = await t.app.deleteMirror.execute({ mirror: 'proyecto', confirm: 'Proyecto' });
      assert.equal(r.deleted, 'proyecto');
      assert.equal((await t.app.listMirrors.execute()).length, 0);
      assert.equal(t.records.records.size, 0);
      assert.deepEqual(t.secrets.forgotten, ['proyecto']);
      assert.deepEqual(t.repositories.removed, ['proyecto']);
      assert.deepEqual(r.webhooks.map((w) => w.platform), ['uno', 'dos']);
      assert.equal(t.git.calls.length, 0, 'nada se envía a las plataformas');
      // Se puede volver a crear con el mismo nombre y los mismos repositorios.
      await t.app.registerMirror.execute({ name: 'proyecto', targets: TWO });
    });

    it('si quitar un webhook falla, el espejo se borra igual y se informa', async () => {
      t.api.failing.add('dos');
      const r = await t.app.deleteMirror.execute({ mirror: 'proyecto', confirm: 'proyecto' });
      assert.deepEqual(r.webhooks.map((w) => [w.platform, w.result]), [['uno', 'ok'], ['dos', 'failed']]);
      assert.equal((await t.app.listMirrors.execute()).length, 0);
    });
  });

  it('el aviso de prueba informa de cada canal, de que no hay ninguno o de por qué falló', async () => {
    await assert.rejects(t.app.testNotifications.execute(), kind('validation'));
    t.tester.results = ['Correo de prueba enviado a yo@example.com.'];
    assert.deepEqual((await t.app.testNotifications.execute()).results, ['Correo de prueba enviado a yo@example.com.']);
    t.tester.failure = 'servidor caído';
    await assert.rejects(t.app.testNotifications.execute(), (e: unknown) => kind('conflict')(e) && /servidor caído/.test((e as Error).message));
  });

  it('un reintento con una plataforma ya quitada envía a las plataformas actuales', async () => {
    t.repositories.heads.set('main', 'b'.repeat(40));
    t.git.next['dos'] = 'failed';
    await t.app.pushChange.execute({ mirror: 'proyecto', branch: 'main', commit: 'b'.repeat(40) });
    delete t.git.next['dos'];
    // Se quita DOS (la que falló) a mano en el catálogo, sin reenviar.
    const mirror = (await t.catalog.get('proyecto'))!;
    await t.catalog.save(mirror.withTargets([TARGETS[0]!, TARGETS[2]!]));
    t.git.calls.length = 0;
    const r = await t.app.retryPending.execute({ mirror: 'proyecto', branch: 'main' });
    assert.equal(r.status, 'in_sync');
    assert.deepEqual(t.git.calls.map((c) => c.platform).sort(), ['tres', 'uno']);
  });
});
