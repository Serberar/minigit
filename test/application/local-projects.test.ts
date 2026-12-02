import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { LocalProjectsUseCase } from '../../src/application/use-cases/local-projects.ts';
import { createTestApp, MemoryWorkFolder, TARGETS } from '../support/fakes.ts';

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
    const off = new LocalProjectsUseCase({ enabled: false, workspace: t.workspace, catalog: t.catalog, repositories: t.repositories, connectors: t.connectors, clock: t.clock, roots: null, workFolder: new MemoryWorkFolder(), auth: { authHeader: () => null } });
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

  it('con espera, responde cuando la búsqueda acaba (sin esperar de más)', async () => {
    t.workspace.add('/disco/web', { origin: 'https://uno.example/u/web.git' });
    const started = await t.app.localProjects.scan();
    assert.equal(started.status, 'scanning');
    const done = await t.app.localProjects.get({ waitMs: 5000 });
    assert.equal(done.status, 'done');
    const t0 = Date.now();
    await t.app.localProjects.get({ waitMs: 5000 });
    assert.ok(Date.now() - t0 < 1000, 'sin búsqueda en marcha, no espera');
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

  it('carpeta de trabajo: hay que elegirla antes de descargar, y tiene que existir', async () => {
    await assert.rejects(t.app.localProjects.download({ mirror: 'proyecto' }), kind('validation'), 'sin carpeta de trabajo');
    for (const bad of ['relativa', 'C:/', 'C:/Windows/System32', '/no/existe']) {
      await assert.rejects(t.app.localProjects.setWorkFolder({ path: bad }), kind('validation'), bad);
    }
    assert.deepEqual(await t.app.localProjects.setWorkFolder({ path: '/casa' }), { path: '/casa', home: t.workspace.homeDir() });
    assert.equal((await t.app.localProjects.get()).workFolder, '/casa');
  });

  it('descarga un proyecto de Minigit, o un repositorio de una cuenta directo del servicio (con su token solo para eso)', async () => {
    await t.app.localProjects.setWorkFolder({ path: '/casa' });
    const m = await t.app.localProjects.download({ mirror: 'proyecto' });
    assert.equal(m.path, '/casa/proyecto');
    assert.equal(m.mirror, 'proyecto');
    const r = await t.app.localProjects.download({ platform: 'uno', remote: 'https://uno.example/yo/web.git' });
    assert.equal(r.path, '/casa/web');
    assert.deepEqual(t.workspace.clones.at(-1), { url: 'https://uno.example/yo/web.git', auth: 'Bearer token-de-uno' });
    await assert.rejects(t.app.localProjects.download({ platform: 'uno', remote: 'https://dos.example/yo/web.git' }), kind('validation'), 'de otra cuenta');
    await assert.rejects(t.app.localProjects.download({ platform: 'uno', remote: 'https://uno.example/yo/web.git' }), kind('conflict'), 'ya existe');
    await assert.rejects(t.app.localProjects.download({}), kind('validation'));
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
      recent: [{ sha: 'a'.repeat(40), subject: 'Mi commit', author: 'Ana', date: '2026-01-01T00:00:00Z', pushed: false }],
      merging: false,
      conflicts: [],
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

  it('ramas: nombres válidos, no juntar la principal consigo misma, choques con sus archivos y borrar', async () => {
    assert.equal((await p().branches({ path: '/disco/web' })).main, 'main');
    for (const bad of ['', 'mal nombre', '../x', '-x', 'a..b']) {
      await assert.rejects(p().createBranch({ path: '/disco/web', name: bad }), kind('validation'), bad);
    }
    assert.equal((await p().createBranch({ path: '/disco/web', name: ' nueva ' })).branch, 'nueva');
    await assert.rejects(p().switchBranch({ path: '/disco/web', branch: 'main', carry: false }), kind('conflict'), 'con cambios sin guardar');
    assert.equal((await p().switchBranch({ path: '/disco/web', branch: 'main', carry: true })).branch, 'main');
    await assert.rejects(p().mergePreview({ path: '/disco/web', branch: 'main' }), kind('validation'));
    assert.deepEqual((await p().mergePreview({ path: '/disco/web', branch: 'nueva' })).commits, ['Trabajo en nueva']);
    t.workspace.mergeConflicts = ['a.txt'];
    assert.deepEqual((await p().merge({ path: '/disco/web', branch: 'nueva', keepConflicts: false })).conflicts, ['a.txt']);
    await p().abortMerge({ path: '/disco/web' });
    await p().deleteBranch({ path: '/disco/web', name: 'nueva', force: true });
    assert.deepEqual(t.workspace.actions, ['create:nueva:', 'switch:main', 'merge:nueva->main', 'abort-merge', 'delete:nueva:forzado']);
    await assert.rejects(p().branches({ path: 'C:/Windows' }), kind('validation'));
  });

  it('enseña qué cambió en un archivo con cambios, y nada de los demás', async () => {
    const d = await p().diff({ path: '/disco/web', file: 'a.txt' });
    assert.deepEqual([d.file, d.binary, /\+después/.test(d.text)], ['a.txt', false, true]);
    assert.equal((await p().status({ path: '/disco/web' })).recent[0]?.subject, 'Mi commit');
    await assert.rejects(p().diff({ path: '/disco/web', file: '../../secreto' }), kind('conflict'));
    await assert.rejects(p().diff({ path: '/disco/web', file: '' }), kind('validation'));
    await assert.rejects(p().diff({ path: 'C:/Windows', file: 'a.txt' }), kind('validation'));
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

// "Hazlo por mí": elegir una carpeta y conectarla a un proyecto de Minigit, con dobles.
describe('conectar una carpeta a un proyecto (Hazlo por mí)', () => {
  let t: ReturnType<typeof createTestApp>;
  const kind = (k: string) => (e: unknown) => (e as { kind?: string }).kind === k;
  const p = () => t.app.localProjects;

  beforeEach(async () => {
    t = createTestApp();
    await t.app.registerMirror.execute({ name: 'proyecto', targets: TARGETS });
  });

  it('elige carpeta con la ventana del sistema; si no la hay, se dice para escribir la ruta', async () => {
    t.workspace.nextPick = '/casa/web';
    assert.deepEqual(await p().pickFolder({ title: 'Elige' }), { path: '/casa/web', supported: true });
    t.workspace.nextPick = null;
    assert.deepEqual(await p().pickFolder({ title: 'Elige' }), { path: null, supported: true }, 'cancelada');
    t.workspace.nextPick = 'unsupported';
    assert.deepEqual(await p().pickFolder({ title: 'Elige' }), { path: null, supported: false });
  });

  it('una carpeta sin git: primer commit con su mensaje, origin a Minigit y sube todo', async () => {
    t.workspace.folderFiles.set('/casa/nuevo', ['index.html', 'app.js']);
    const preview = await p().previewFolder({ path: '/casa/nuevo' });
    assert.deepEqual([preview.isRepo, preview.files, preview.blocked], [false, 2, null]);
    const project = await p().linkFolder({ path: '/casa/nuevo', mirror: 'proyecto', message: 'Empiezo' });
    assert.equal(project.mirror, 'proyecto');
    assert.deepEqual(t.workspace.actions, ['init:Empiezo', 'push-all:origin']);
    assert.ok((t.app.localProjects as LocalProjectsUseCase).known('/casa/nuevo'), 'ya es uno de los proyectos de este equipo');
  });

  it('una carpeta con git: su origin de antes queda como "plataforma" y no se hace ningún commit', async () => {
    t.workspace.add('/casa/clon', { origin: 'https://uno.example/u/proyecto.git' });
    const project = await p().linkFolder({ path: '/casa/clon', mirror: 'proyecto' });
    assert.deepEqual(project.remotes.map((r) => [r.name, r.mirror]).sort(), [['origin', 'proyecto'], ['plataforma', null]]);
    assert.deepEqual(t.workspace.actions, ['push-all:origin']);
    // Volver a conectarla no cambia nada más (origin ya es Minigit).
    await p().linkFolder({ path: '/casa/clon', mirror: 'proyecto' });
    assert.deepEqual((await t.workspace.inspect('/casa/clon'))!.remotes.map((r) => r.name).sort(), ['origin', 'plataforma']);
  });

  it('no deja conectar carpetas peligrosas o equivocadas', async () => {
    t.workspace.add('/casa/padre', {});
    t.workspace.folderFiles.set('/casa/enorme', Array.from({ length: 20_001 }, (_, i) => `f${i}`));
    const cases: [string, RegExp][] = [
      ['relativa/carpeta', /ruta completa/],
      ['C:\\', /disco entero/],
      ['/casa', /carpeta de usuario/],
      ['C:\\Windows\\System32', /del sistema/],
      ['/casa/no-existe', /no existe/],
      ['/casa/padre/sub', /dentro de otro proyecto/],
      ['/casa/enorme', /demasiados/],
    ];
    for (const [path, why] of cases) {
      assert.match((await p().previewFolder({ path })).blocked ?? '', why, path);
      await assert.rejects(p().linkFolder({ path, mirror: 'proyecto' }), kind('validation'), path);
    }
    await assert.rejects(p().linkFolder({ path: '/casa/padre', mirror: 'nada' }), kind('not_found'));
    assert.deepEqual(t.workspace.actions, []);
  });

  it('avisa de archivos con contraseñas y dice por qué no se pudo subir', async () => {
    t.workspace.folderFiles.set('/casa/con-env', ['app.js', '.env']);
    assert.equal((await p().previewFolder({ path: '/casa/con-env' })).warnings.length, 1);
    t.workspace.add('/casa/otra', {});
    t.workspace.rejectPush = true;
    await assert.rejects(p().linkFolder({ path: '/casa/otra', mirror: 'proyecto' }), (e: any) => e.kind === 'conflict' && /historia distinta/.test(e.message));
  });

  it('abre en el explorador solo carpetas de tus proyectos', async () => {
    t.workspace.add('/disco/web', {});
    await assert.rejects(p().openFolder({ path: '/disco/web' }), kind('validation'), 'aún no es de los encontrados');
    await p().scan();
    await (p() as LocalProjectsUseCase).whenIdle();
    await p().openFolder({ path: '/disco/web' });
    assert.deepEqual(t.workspace.actions, ['open:/disco/web']);
  });
});
