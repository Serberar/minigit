import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { createTestApp, TARGETS } from '../support/fakes.ts';

const kind = (k: string) => (e: unknown) => (e as { kind?: string }).kind === k;

// Crear repositorios con las API de las plataformas.
describe('automatización con las API de las plataformas', () => {
  let t: ReturnType<typeof createTestApp>;

  beforeEach(() => {
    t = createTestApp();
  });

  it('crea el repositorio en cada plataforma y registra el espejo', async () => {
    const r = await t.app.createMirror.execute({
      name: 'Nuevo',
      private: true,
      description: 'Mi proyecto',
      platforms: [{ platform: 'uno' }, { platform: 'dos', owner: 'mi-org' }],
    });
    assert.deepEqual(t.api.calls.slice(0, 2), ['repo:uno:yo/nuevo:privado', 'repo:dos:mi-org/nuevo:privado']);
    assert.deepEqual(r.mirror.targets.map((x) => x.remote), ['https://uno.example/yo/nuevo.git', 'https://dos.example/mi-org/nuevo.git']);
    assert.deepEqual(r.repositories.map((x) => x.created), [true, true]);
    assert.deepEqual(t.repositories.provisioned, ['nuevo']);
  });

  it('si el repositorio ya existe en una plataforma, lo reutiliza', async () => {
    t.api.existing.add('https://uno.example/yo/nuevo.git');
    const r = await t.app.createMirror.execute({ name: 'nuevo', private: false, platforms: [{ platform: 'uno' }, { platform: 'dos' }] });
    assert.deepEqual(r.repositories.map((x) => [x.platform, x.created]), [['uno', false], ['dos', true]]);
  });

  it('si una plataforma falla, no registra nada y dice qué se creó ya', async () => {
    t.api.failing.add('dos');
    await assert.rejects(
      t.app.createMirror.execute({ name: 'nuevo', private: true, platforms: [{ platform: 'uno' }, { platform: 'dos' }] }),
      (e: unknown) => kind('conflict')(e) && /DOS: sin permiso.*Ya se crearon: UNO/.test((e as Error).message),
    );
    assert.deepEqual(t.repositories.provisioned, []);
    assert.equal((await t.app.listMirrors.execute()).length, 0);

    // Al repetir, el de UNO se reutiliza.
    t.api.failing.delete('dos');
    const r = await t.app.createMirror.execute({ name: 'nuevo', private: true, platforms: [{ platform: 'uno' }, { platform: 'dos' }] });
    assert.deepEqual(r.repositories.map((x) => x.created), [false, true]);
  });

  it('valida antes de crear nada: token, plataformas, dueños, nombre', async () => {
    t.api.withoutToken.add('tres');
    const create = (input: Parameters<typeof t.app.createMirror.execute>[0]) => t.app.createMirror.execute(input);
    await assert.rejects(create({ name: 'x', private: true, platforms: [{ platform: 'uno' }, { platform: 'tres' }] }), /Falta el token de TRES/);
    await assert.rejects(create({ name: 'x', private: true, platforms: [{ platform: 'uno' }] }), kind('validation'));
    await assert.rejects(create({ name: 'x', private: true, platforms: [{ platform: 'uno' }, { platform: 'uno' }] }), kind('validation'));
    await assert.rejects(create({ name: 'x', private: true, platforms: [{ platform: 'uno', owner: '../otro' }, { platform: 'dos' }] }), kind('validation'));
    await assert.rejects(create({ name: 'x', private: true, platforms: [{ platform: 'uno', owner: 'a/../b' }, { platform: 'dos' }] }), kind('validation'));
    await assert.rejects(create({ name: '../x', private: true, platforms: [{ platform: 'uno' }, { platform: 'dos' }] }), kind('validation'));
    await t.app.registerMirror.execute({ name: 'proyecto', targets: TARGETS });
    await assert.rejects(create({ name: 'proyecto', private: true, platforms: [{ platform: 'uno' }, { platform: 'dos' }] }), kind('conflict'));
    assert.deepEqual(t.api.calls, [], 'no se llamó a ninguna API');
  });
});
