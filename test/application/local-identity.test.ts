import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { LocalIdentityUseCase } from '../../src/application/use-cases/local-identity.ts';
import type { LocalProjectsUseCase } from '../../src/application/use-cases/local-projects.ts';
import { createTestApp, MemoryIdentityStore } from '../support/fakes.ts';

const kind = (k: string) => (e: unknown) => (e as { kind?: string }).kind === k;

// Identidad de git de este equipo, con dobles.
describe('identidad de git de este equipo', () => {
  let t: ReturnType<typeof createTestApp>;
  const id = () => t.app.localIdentity;

  beforeEach(async () => {
    t = createTestApp();
    t.workspace.add('/disco/web', { origin: 'https://uno.example/u/web.git' });
    await t.app.localProjects.scan();
    await (t.app.localProjects as LocalProjectsUseCase).whenIdle();
  });

  it('da la identidad global y las carpetas', async () => {
    assert.deepEqual(await id().get(), { global: { name: 'Ana', email: 'ana@x' }, folders: [] });
  });

  it('cambia la global y por carpeta, con datos válidos', async () => {
    assert.deepEqual((await id().setGlobal({ name: ' Ana García ', email: 'ana@casa.example' })).global, { name: 'Ana García', email: 'ana@casa.example' });
    for (const bad of [{ name: '', email: 'a@b' }, { name: 'Ana', email: 'sin-arroba' }, { name: 'Ana\n[core]', email: 'a@b' }, { name: 'Ana', email: 'a@b"x' }]) {
      await assert.rejects(id().setGlobal(bad), kind('validation'), JSON.stringify(bad));
    }
    const v = await id().setFolder({ folder: '/casa/trabajo', name: 'Ana', email: 'ana@empresa.example' });
    assert.deepEqual(v.folders, [{ folder: '/casa/trabajo', name: 'Ana', email: 'ana@empresa.example' }]);
    for (const folder of ['relativa', '/casa/*', '/casa/[x]', 'C:"x']) {
      await assert.rejects(id().setFolder({ folder, name: 'Ana', email: 'a@b' }), kind('validation'), folder);
    }
    await assert.rejects(id().setFolder({ folder: '/no/existe', name: 'Ana', email: 'a@b' }), kind('conflict'));
    assert.deepEqual((await id().removeFolder({ folder: '/casa/trabajo' })).folders, []);
    await assert.rejects(id().removeFolder({ folder: '/casa/trabajo' }), kind('conflict'));
  });

  it('la de un proyecto encontrado: la suya, la que usa de verdad, y volver a heredar', async () => {
    const p = await id().setProject({ path: '/disco/web', name: '', email: 'otra@x.example' });
    assert.deepEqual(p.own, { name: '', email: 'otra@x.example' });
    assert.deepEqual(p.effective, { name: 'Ana', email: 'ana@x' });
    assert.deepEqual((await id().setProject({ path: '/disco/web', name: '', email: '' })).own, { name: '', email: '' });
    await assert.rejects(id().project({ path: 'C:/Windows' }), kind('validation'));
    await assert.rejects(id().setProject({ path: '/disco/web', name: '', email: 'mal' }), kind('validation'));
  });

  it('sin Minigit en local, no existe', async () => {
    const off = new LocalIdentityUseCase({ enabled: false, store: new MemoryIdentityStore(), workspace: t.workspace, projects: { known: () => true, refresh: async () => undefined } });
    await assert.rejects(off.get(), kind('not_found'));
    await assert.rejects(off.project({ path: '/disco/web' }), kind('not_found'));
  });
});
