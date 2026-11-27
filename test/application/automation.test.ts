import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { ConfigureWebhooksUseCase } from '../../src/application/use-cases/configure-webhooks.ts';
import { createTestApp, TARGETS } from '../support/fakes.ts';

const kind = (k: string) => (e: unknown) => (e as { kind?: string }).kind === k;

// Crear repositorios y webhooks con las API de las plataformas.
describe('automatización con las API de las plataformas', () => {
  let t: ReturnType<typeof createTestApp>;

  beforeEach(() => {
    t = createTestApp();
  });

  it('crea el repositorio en cada plataforma, registra el espejo y configura los webhooks', async () => {
    const r = await t.app.createMirror.execute({
      name: 'Nuevo',
      private: true,
      description: 'Mi proyecto',
      platforms: [{ platform: 'uno' }, { platform: 'dos', owner: 'mi-org' }],
    });
    assert.deepEqual(t.api.calls.slice(0, 2), ['repo:uno:yo/nuevo:privado', 'repo:dos:mi-org/nuevo:privado']);
    assert.deepEqual(r.mirror.targets.map((x) => x.remote), ['https://uno.example/yo/nuevo.git', 'https://dos.example/mi-org/nuevo.git']);
    assert.deepEqual(r.repositories.map((x) => x.created), [true, true]);
    assert.deepEqual(r.webhooks.map((w) => [w.platform, w.result]), [['uno', 'ok'], ['dos', 'ok']]);
    assert.ok(t.api.calls.includes('hook:uno:https://minigit.example/webhooks/nuevo/uno:secreto-nuevo-uno'));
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

  it('configura los webhooks de un espejo existente, cada plataforma por separado', async () => {
    await t.app.registerMirror.execute({ name: 'proyecto', targets: TARGETS });
    t.api.failing.add('dos');
    t.api.withoutToken.add('tres');
    const r = await t.app.configureWebhooks.execute({ mirror: 'proyecto' });
    assert.deepEqual(r.map((o) => [o.platform, o.result]), [['uno', 'ok'], ['dos', 'failed'], ['tres', 'failed']]);
    assert.match(r[2]?.detail ?? '', /Falta el token de TRES/);
  });

  it('sin dirección pública no configura webhooks (las plataformas no podrían llegar)', async () => {
    await t.app.registerMirror.execute({ name: 'proyecto', targets: TARGETS });
    for (const baseUrl of ['http://127.0.0.1:4000', 'http://localhost:4000', 'http://[::1]:4000']) {
      const local = new ConfigureWebhooksUseCase({ catalog: t.catalog, connectors: t.connectors, secrets: t.secrets, api: t.api, baseUrl });
      await assert.rejects(local.execute({ mirror: 'proyecto' }), kind('validation'), baseUrl);
    }
  });
});
