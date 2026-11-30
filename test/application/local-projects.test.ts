import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { LocalProjectsUseCase } from '../../src/application/use-cases/local-projects.ts';
import { createTestApp, TARGETS } from '../support/fakes.ts';

const kind = (k: string) => (e: unknown) => (e as { kind?: string }).kind === k;

// Proyectos de este equipo, con dobles: búsqueda en segundo plano y a qué apunta cada remoto.
describe('proyectos de este equipo', () => {
  let t: ReturnType<typeof createTestApp>;

  beforeEach(async () => {
    t = createTestApp();
    await t.app.registerMirror.execute({ name: 'proyecto', targets: TARGETS });
  });

  it('antes de buscar no hay nada; buscar recorre las raíces configuradas', async () => {
    const before = await t.app.localProjects.get();
    assert.equal(before.status, 'idle');
    assert.deepEqual(before.roots, ['/disco']);
    t.workspace.add('/disco/web', { origin: 'https://uno.example/u/web.git' });
    const started = await t.app.localProjects.scan();
    assert.equal(started.status, 'scanning');
    await (t.app.localProjects as LocalProjectsUseCase).whenIdle();
    const done = await t.app.localProjects.get();
    assert.equal(done.status, 'done');
    assert.equal(done.found, 1);
    assert.deepEqual(t.workspace.scans, [['/disco']]);
  });

  it('dice a qué apunta cada remoto: un espejo (local o por HTTP), una plataforma o nada conocido', async () => {
    t.workspace.add('/disco/a', { minigit: '\\repos\\proyecto.git\\', origin: 'https://uno.example/u/proyecto.git' });
    t.workspace.add('/disco/b', { minigit: 'https://mi-servidor.example/git/proyecto.git' });
    t.workspace.add('/disco/c', { origin: 'https://otra.example/x/y.git' });
    t.workspace.add('/disco/d', {}, null);
    await t.app.localProjects.scan();
    await (t.app.localProjects as LocalProjectsUseCase).whenIdle();
    const { projects } = await t.app.localProjects.get();
    const byPath = Object.fromEntries(projects.map((p) => [p.path, p]));
    assert.equal(byPath['/disco/a']!.mirror, 'proyecto', 'ruta local con otras barras');
    assert.deepEqual(byPath['/disco/a']!.remotes.find((r) => r.name === 'origin')!.platforms, [{ platform: 'uno', label: 'UNO' }]);
    assert.equal(byPath['/disco/b']!.mirror, 'proyecto', 'por HTTP');
    assert.deepEqual(byPath['/disco/c']!.remotes[0]!.platforms, []);
    assert.equal(byPath['/disco/c']!.mirror, null);
    assert.deepEqual([byPath['/disco/d']!.remotes, byPath['/disco/d']!.branch], [[], null]);
  });

  it('sin Minigit en local, no existe', async () => {
    const off = new LocalProjectsUseCase({ enabled: false, workspace: t.workspace, catalog: t.catalog, repositories: t.repositories, connectors: t.connectors, clock: t.clock, roots: null });
    await assert.rejects(off.get(), kind('not_found'));
    await assert.rejects(off.scan(), kind('not_found'));
    assert.deepEqual(t.workspace.scans, []);
  });
});
