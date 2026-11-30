import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { createTestApp, SHA_A, TARGETS } from '../support/fakes.ts';

const kind = (k: string) => (e: unknown) => (e as { kind?: string }).kind === k;

// Ajustes del repositorio en todas las plataformas a la vez, con dobles.
describe('ajustes del repositorio en todas las plataformas', () => {
  let t: ReturnType<typeof createTestApp>;
  const update = (input: Record<string, unknown>) => t.app.repositorySettings.update({ mirror: 'proyecto', ...input });

  beforeEach(async () => {
    t = createTestApp();
    await t.app.registerMirror.execute({ name: 'proyecto', targets: TARGETS });
    t.repositories.heads.set('main', SHA_A);
  });

  it('lee los ajustes de cada plataforma; sin token o con error, lo dice', async () => {
    t.api.withoutToken.add('tres');
    t.api.failing.add('dos');
    const s = await t.app.repositorySettings.get({ mirror: 'proyecto' });
    assert.equal(s.defaultBranch, 'main');
    assert.deepEqual(
      s.platforms.map((p) => [p.platform, p.settings?.name ?? null, p.error]),
      [
        ['uno', 'proyecto', null],
        ['dos', null, 'sin permiso'],
        ['tres', null, 'Sin token para usar la API de esta plataforma.'],
      ],
    );
  });

  it('cambia la descripción y la visibilidad en todas a la vez', async () => {
    const r = await update({ description: 'Nueva\ndescripción', private: false });
    assert.deepEqual(r.outcomes.map((o) => o.result), ['ok', 'ok', 'ok']);
    assert.ok(t.api.calls.includes('update:uno:{"description":"Nueva descripción","private":false}'), 'sin saltos de línea');
    assert.ok(r.settings.platforms.every((p) => p.settings?.private === false));
  });

  it('una plataforma que falla no impide las demás', async () => {
    t.api.failing.add('dos');
    const r = await update({ archived: true });
    assert.deepEqual(r.outcomes.map((o) => [o.platform, o.result]), [['uno', 'ok'], ['dos', 'failed'], ['tres', 'ok']]);
  });

  it('al renombrar, el espejo pasa a usar las direcciones nuevas', async () => {
    await update({ name: 'renombrado' });
    const mirror = await t.app.getMirror.execute({ name: 'proyecto' });
    assert.deepEqual(mirror.targets.map((x) => x.remote), [
      'https://uno.example/u/renombrado.git',
      'https://dos.example/u/renombrado.git',
      'https://tres.example/u/renombrado.git',
    ]);
  });

  it('la rama por defecto tiene que estar en Minigit, y Minigit también la cambia', async () => {
    await assert.rejects(update({ defaultBranch: 'no-existe' }), kind('validation'));
    t.repositories.heads.set('desarrollo', SHA_A);
    await update({ defaultBranch: 'desarrollo' });
    assert.equal(t.repositories.defaultName, 'desarrollo');
  });

  it('rechaza nombres no válidos y no cambiar nada', async () => {
    for (const name of ['', 'con espacio', '../x', 'a/b', 'x.git', '..']) await assert.rejects(update({ name }), kind('validation'), name);
    await assert.rejects(update({ defaultBranch: '--force' }), kind('validation'));
    await assert.rejects(update({}), kind('validation'));
    await assert.rejects(t.app.repositorySettings.get({ mirror: 'nada' }), kind('not_found'));
    assert.ok(!t.api.calls.some((c) => c.startsWith('update')));
  });
});
