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

describe('clonar y conectar proyectos de este equipo', () => {
  let t: ReturnType<typeof createTestApp>;
  const kind = (k: string) => (e: unknown) => (e as { kind?: string }).kind === k;
  const scan = async () => {
    await t.app.localProjects.scan();
    await (t.app.localProjects as LocalProjectsUseCase).whenIdle();
  };

  beforeEach(async () => {
    t = createTestApp();
    await t.app.registerMirror.execute({ name: 'proyecto', targets: TARGETS });
  });

  it('clona un espejo: su origin es Minigit y aparece entre los proyectos', async () => {
    const p = await t.app.localProjects.clone({ mirror: 'proyecto', parent: '/casa', folder: '' });
    assert.equal(p.path, '/casa/proyecto', 'sin nombre, el del espejo');
    assert.equal(p.mirror, 'proyecto');
    assert.ok((await t.app.localProjects.get()).projects.some((x) => x.path === '/casa/proyecto'));
    await assert.rejects(t.app.localProjects.clone({ mirror: 'proyecto', parent: '/casa', folder: '' }), kind('conflict'), 'ya existe');
    await assert.rejects(t.app.localProjects.clone({ mirror: 'proyecto', parent: '/no-existe', folder: 'x' }), kind('conflict'));
    for (const folder of ['a/b', '..', 'a:b', 'a\\b', 'x\u0000']) {
      await assert.rejects(t.app.localProjects.clone({ mirror: 'proyecto', parent: '/casa', folder }), kind('validation'), folder);
    }
  });

  it('sugiere el espejo de un proyecto cuyo repositorio ya está en él, y lo conecta guardando el origin anterior', async () => {
    t.workspace.add('/disco/clon', { origin: TARGETS[0]!.remote });
    await scan();
    const before = (await t.app.localProjects.get()).projects[0]!;
    assert.deepEqual([before.mirror, before.suggestedMirror], [null, 'proyecto']);
    const p = await t.app.localProjects.connect({ path: '/disco/clon', mirror: 'proyecto', mode: 'origin' });
    assert.deepEqual(p.remotes.map((r) => [r.name, r.mirror]).sort(), [['origin', 'proyecto'], ['plataforma', null]]);
    assert.equal(p.mirror, 'proyecto');
  });

  it('o añade un remoto "minigit" sin tocar los demás', async () => {
    t.workspace.add('/disco/clon', { origin: TARGETS[0]!.remote, plataforma: 'https://dos.example/u/x.git' });
    await scan();
    const p = await t.app.localProjects.connect({ path: '/disco/clon', mirror: 'proyecto', mode: 'add' });
    assert.deepEqual(p.remotes.map((r) => r.name).sort(), ['minigit', 'origin', 'plataforma']);
  });

  it('solo actúa sobre proyectos encontrados y con datos válidos', async () => {
    t.workspace.add('/disco/clon', { origin: TARGETS[0]!.remote });
    await assert.rejects(t.app.localProjects.connect({ path: '/disco/clon', mirror: 'proyecto', mode: 'add' }), kind('validation'), 'sin buscar antes');
    await scan();
    await assert.rejects(t.app.localProjects.connect({ path: 'C:/Windows', mirror: 'proyecto', mode: 'add' }), kind('validation'));
    await assert.rejects(t.app.localProjects.connect({ path: '/disco/clon', mirror: 'nada', mode: 'add' }), kind('not_found'));
    await assert.rejects(t.app.localProjects.connect({ path: '/disco/clon', mirror: 'proyecto', mode: 'borrar' }), kind('validation'));
  });
});

describe('estado y acciones de un proyecto de este equipo', () => {
  let t: ReturnType<typeof createTestApp>;
  const kind = (k: string) => (e: unknown) => (e as { kind?: string }).kind === k;
  const p = () => t.app.localProjects;

  beforeEach(async () => {
    t = createTestApp();
    t.workspace.add('/disco/web', { origin: 'https://uno.example/u/web.git' });
    t.workspace.statuses.set('/disco/web', {
      branch: 'main',
      upstream: 'origin/main',
      ahead: 1,
      behind: 2,
      changes: [{ code: 'M', file: 'a.txt', from: null }, { code: '??', file: 'secreto.env', from: null }],
      incoming: ['Arreglo de otra persona'],
      outgoing: ['Mi commit'],
      offline: false,
    });
    await p().scan();
    await (p() as LocalProjectsUseCase).whenIdle();
  });

  it('da el estado y permite descartar, ignorar, traer y subir', async () => {
    const s = await p().status({ path: '/disco/web' });
    assert.deepEqual([s.ahead, s.behind, s.changes.length, s.incoming, s.outgoing], [1, 2, 2, ['Arreglo de otra persona'], ['Mi commit']]);
    assert.deepEqual((await p().ignore({ path: '/disco/web', files: ['secreto.env'] })).changes.map((c) => c.file), ['a.txt']);
    assert.equal((await p().pull({ path: '/disco/web' })).behind, 0);
    await assert.rejects(p().publish({ path: '/disco/web', message: '   ' }), kind('validation'), 'con cambios, hace falta mensaje');
    const after = await p().publish({ path: '/disco/web', message: 'Arreglo el menú' });
    assert.deepEqual([after.changes.length, after.ahead], [0, 0]);
    assert.deepEqual(t.workspace.actions, ['ignore:secreto.env', 'pull', 'push:Arreglo el menú']);
  });

  it('descartar un archivo que no tiene cambios es un conflicto con el motivo; todos, a la vez', async () => {
    await assert.rejects(p().discard({ path: '/disco/web', file: '../../importante.txt' }), kind('conflict'));
    assert.equal((await p().discard({ path: '/disco/web' })).changes.length, 0);
  });

  it('solo sobre proyectos encontrados', async () => {
    for (const action of [() => p().status({ path: 'C:/' }), () => p().discard({ path: '/otro' }), () => p().pull({ path: '/disco' })]) {
      await assert.rejects(action(), kind('validation'));
    }
    await assert.rejects(p().ignore({ path: '/disco/web', files: [] }), kind('validation'));
    assert.deepEqual(t.workspace.actions, []);
  });
});
