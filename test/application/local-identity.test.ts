import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { LocalIdentityUseCase } from '../../src/application/use-cases/local-identity.ts';
import type { LocalProjectsUseCase } from '../../src/application/use-cases/local-projects.ts';
import { createTestApp, MemoryIdentityStore } from '../support/fakes.ts';

const kind = (k: string) => (e: unknown) => (e as { kind?: string }).kind === k;

// Identidad de git y claves SSH de este equipo, con dobles.
describe('identidad y claves SSH de este equipo', () => {
  let t: ReturnType<typeof createTestApp>;
  const id = () => t.app.localIdentity;

  beforeEach(async () => {
    t = createTestApp();
    t.workspace.add('/disco/web', { origin: 'https://uno.example/u/web.git' });
    await t.app.localProjects.scan();
    await (t.app.localProjects as LocalProjectsUseCase).whenIdle();
  });

  it('da la identidad global, las carpetas, las claves y a qué plataformas se puede subir una clave', async () => {
    t.api.withoutToken.add('tres');
    const v = await id().get();
    assert.deepEqual(v.global, { name: 'Ana', email: 'ana@x' });
    assert.deepEqual(
      v.platforms.map((p) => [p.platform, p.host, p.canUpload]),
      [['uno', 'uno.example', true], ['dos', 'dos.example', true], ['tres', 'tres.example', false]],
    );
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

  it('crea una clave, la sube a una plataforma, la prueba y la quita', async () => {
    const v = await id().createKey({ alias: 'Trabajo', host: 'uno.example', email: 'ana@empresa.example' });
    assert.deepEqual(v.keys.map((k) => [k.alias, k.host, k.cloneExample]), [['trabajo', 'uno.example', 'git@trabajo:usuario/repositorio.git']]);
    await assert.rejects(id().createKey({ alias: 'trabajo', host: 'uno.example', email: 'a@b' }), kind('conflict'));
    for (const bad of [{ alias: '-o', host: 'x', email: 'a@b' }, { alias: 'a b', host: 'x', email: 'a@b' }, { alias: 'x', host: 'host -oProxyCommand=x', email: 'a@b' }, { alias: 'x', host: 'x', email: '' }]) {
      await assert.rejects(id().createKey(bad), kind('validation'), JSON.stringify(bad));
    }
    assert.deepEqual(await id().uploadKey({ alias: 'trabajo', platform: 'uno' }), { platform: 'uno', label: 'UNO' });
    assert.equal(t.api.calls.at(-1), 'ssh-key:uno:Minigit trabajo (portátil):ssh-ed25519 AAAAtrabajo ana@empresa.example');
    t.api.failing.add('dos');
    await assert.rejects(id().uploadKey({ alias: 'trabajo', platform: 'dos' }), kind('conflict'));
    t.api.withoutToken.add('tres');
    await assert.rejects(id().uploadKey({ alias: 'trabajo', platform: 'tres' }), kind('conflict'));
    await assert.rejects(id().uploadKey({ alias: 'nada', platform: 'uno' }), kind('not_found'));
    assert.equal((await id().testKey({ alias: 'trabajo' })).ok, true);
    await assert.rejects(id().testKey({ alias: 'nada' }), kind('not_found'));
    assert.deepEqual((await id().removeKey({ alias: 'trabajo' })).keys, []);
  });

  it('sin Minigit en local, no existe', async () => {
    const off = new LocalIdentityUseCase({ enabled: false, store: new MemoryIdentityStore(), workspace: t.workspace, projects: { known: () => true, refresh: async () => undefined }, connectors: t.connectors, api: t.api, machine: 'x' });
    await assert.rejects(off.get(), kind('not_found'));
    await assert.rejects(off.createKey({ alias: 'a', host: 'b', email: 'c@d' }), kind('not_found'));
    await assert.rejects(off.project({ path: '/disco/web' }), kind('not_found'));
  });
});
