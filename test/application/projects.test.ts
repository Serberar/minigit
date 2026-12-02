import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import type { LocalProjectsUseCase } from '../../src/application/use-cases/local-projects.ts';
import { branchName, commitSha } from '../../src/domain/values.ts';
import { createTestApp, SHA_A, TARGETS } from '../support/fakes.ts';

const repo = (platform: string, full: string, extra: Record<string, unknown> = {}) => ({
  fullName: full,
  name: full.split('/').pop()!,
  owner: full.split('/')[0]!,
  private: true,
  description: '',
  remote: `https://${platform}.example/${full}.git`,
  webUrl: `https://${platform}.example/${full}`,
  updatedAt: '2026-01-01T00:00:00Z',
  defaultBranch: 'main',
  archived: false,
  ...extra,
});

// Inicio: todos los proyectos, los de Minigit y los de cada cuenta, con dobles.
describe('inicio: tus proyectos', () => {
  let t: ReturnType<typeof createTestApp>;
  const list = (refresh = false) => t.app.projects.list({ refresh });

  beforeEach(() => {
    t = createTestApp();
    t.api.withoutToken.add('tres');
  });

  it('una pestaña por cuenta; tuyos y compartidos contigo; el mismo nombre en otra cuenta', async () => {
    t.api.repositories['uno'] = [repo('uno', 'yo-uno/web'), repo('uno', 'empresa/sgi'), repo('uno', 'yo-uno/viejo', { archived: true })];
    t.api.repositories['dos'] = [repo('dos', 'yo-dos/web', { private: false })];
    const v = await list();
    assert.deepEqual(v.accounts, [
      { platform: 'uno', label: 'UNO', login: 'yo-uno', error: null, permissions: null },
      { platform: 'dos', label: 'DOS', login: 'yo-dos', error: null, permissions: null },
    ]);
    const by = Object.fromEntries(v.repositories.map((r) => [`${r.platform}:${r.fullName}`, r]));
    assert.deepEqual([by['uno:yo-uno/web']!.mine, by['uno:empresa/sgi']!.mine], [true, false]);
    assert.deepEqual(by['uno:yo-uno/web']!.alsoIn, ['DOS']);
    assert.deepEqual(by['dos:yo-dos/web']!.alsoIn, ['UNO']);
    assert.equal(by['uno:yo-uno/viejo']!.archived, true);
    assert.equal(v.local, true);
  });

  it('una cuenta que falla lo dice en su pestaña sin romper las demás', async () => {
    t.api.repositories['dos'] = [repo('dos', 'yo-dos/a')];
    t.api.failing.add('uno');
    const v = await list();
    const uno = v.accounts.find((a) => a.platform === 'uno')!;
    assert.match(uno.error!, /token caducado|sin permiso/);
    assert.deepEqual(v.repositories.map((r) => r.fullName), ['yo-dos/a']);
  });

  it('los proyectos de Minigit: cómo están en cada servicio, si están archivados y su carpeta', async () => {
    await t.app.registerMirror.execute({ name: 'proyecto', targets: TARGETS });
    t.api.repositories['uno'] = [repo('uno', 'u/proyecto', { description: 'Mi web', archived: true })];
    t.api.repositories['dos'] = [repo('dos', 'u/proyecto', { archived: true, private: false })];
    t.workspace.add('/disco/proyecto', { origin: '/repos/proyecto.git' });
    let v = await list();
    let p = v.mirrors[0]!;
    assert.deepEqual([p.name, p.state, p.description, p.archived, p.private], ['proyecto', 'empty', 'Mi web', true, true]);
    assert.deepEqual(p.targets.map((x) => [x.label, x.state]), [['UNO', 'empty'], ['DOS', 'empty'], ['TRES', 'empty']]);
    // La primera vez busca las carpetas en segundo plano; cuando termina, aparece la del proyecto.
    await (t.app.localProjects as LocalProjectsUseCase).whenIdle();
    v = await list();
    p = v.mirrors[0]!;
    assert.equal(p.folder, '/disco/proyecto');
    // Un cambio que no llegó a un servicio: ese servicio queda pendiente y el proyecto también.
    t.repositories.heads.set('main', SHA_A);
    t.repositories.branches = [{ branch: branchName('main'), commit: commitSha(SHA_A) }];
    t.git.next['dos'] = 'failed';
    await t.app.pushChange.execute({ mirror: 'proyecto', branch: 'main', commit: SHA_A });
    p = (await list()).mirrors[0]!;
    assert.equal(p.state, 'pending');
    assert.deepEqual(p.targets.map((x) => [x.label, x.state]), [['UNO', 'ok'], ['DOS', 'pending'], ['TRES', 'ok']]);
    // Ya en Minigit: sus repositorios no salen como "también en".
    assert.ok((await list()).repositories.every((r) => r.mirror === 'proyecto' && r.alsoIn.length === 0));
  });

  it('las listas de los servicios se guardan un momento; refresh vuelve a preguntar', async () => {
    t.api.repositories['uno'] = [repo('uno', 'yo-uno/a')];
    await list();
    await list();
    assert.equal(t.api.calls.filter((c) => c.startsWith('list:uno')).length, 1);
    await list(true);
    assert.equal(t.api.calls.filter((c) => c.startsWith('list:uno')).length, 2);
    t.clock.current = new Date(t.clock.current.getTime() + 61_000);
    await list();
    assert.equal(t.api.calls.filter((c) => c.startsWith('list:uno')).length, 3, 'caducada');
  });

  it('archiva y desarchiva un repositorio de una cuenta, o un proyecto en todos sus servicios', async () => {
    const r = await t.app.projects.change({ platform: 'uno', remote: 'https://uno.example/yo/a.git', archived: true });
    assert.deepEqual(r.outcomes.map((o) => [o.label, o.result]), [['UNO', 'ok']]);
    assert.ok(t.api.calls.includes('update:uno:{"archived":true}'));
    await assert.rejects(t.app.projects.change({ platform: 'uno', remote: 'https://dos.example/yo/a.git', archived: true }), (e: any) => e.kind === 'validation');
    await assert.rejects(t.app.projects.change({ archived: true }), (e: any) => e.kind === 'validation');
    t.api.failing.add('uno');
    const failed = await t.app.projects.change({ platform: 'uno', remote: 'https://uno.example/yo/a.git', archived: false });
    assert.equal(failed.outcomes[0]!.result, 'failed');
    t.api.failing.delete('uno');
    await t.app.registerMirror.execute({ name: 'proyecto', targets: TARGETS.slice(0, 2) });
    const m = await t.app.projects.change({ mirror: 'proyecto', archived: true });
    assert.deepEqual(m.outcomes.map((o) => o.result), ['ok', 'ok']);
  });

  it('un proyecto archivado en todas sus plataformas deja de admitir push en Minigit; desarchivado, los vuelve a admitir', async () => {
    await t.app.registerMirror.execute({ name: 'viejo', targets: [{ platform: 'uno', remote: 'https://uno.example/u/viejo.git' }, { platform: 'dos', remote: 'https://dos.example/u/viejo.git' }] });
    t.api.repositories['uno'] = [repo('uno', 'u/viejo', { archived: true })];
    t.api.repositories['dos'] = [repo('dos', 'u/viejo', { archived: true })];
    await list(true);
    assert.ok(t.repositories.archived.has('viejo'));
    t.api.repositories['dos'] = [repo('dos', 'u/viejo', { archived: false })];
    await list(true);
    assert.ok(!t.repositories.archived.has('viejo'), 'solo archivado del todo');
  });

  it('archivar lo que ya está archivado no es un error ni se vuelve a pedir', async () => {
    const remote = 'https://uno.example/yo/a.git';
    await t.app.projects.change({ platform: 'uno', remote, archived: true });
    const before = t.api.calls.filter((c) => c.startsWith('update:')).length;
    const again = await t.app.projects.change({ platform: 'uno', remote, archived: true });
    assert.deepEqual(again.outcomes.map((o) => [o.result, o.detail]), [['ok', 'Archivado: ya lo estaba']]);
    assert.equal(t.api.calls.filter((c) => c.startsWith('update:')).length, before, 'no se pide otra vez');
  });

  it('lo hace privado o público, y sin nada que cambiar es un error', async () => {
    const r = await t.app.projects.change({ platform: 'uno', remote: 'https://uno.example/yo/a.git', private: false });
    assert.deepEqual(r.outcomes.map((o) => [o.result, o.detail]), [['ok', 'Público']]);
    assert.ok(t.api.calls.includes('update:uno:{"private":false}'));
    await assert.rejects(t.app.projects.change({ platform: 'uno', remote: 'https://uno.example/yo/a.git' }), (e: any) => e.kind === 'validation');
  });
});

describe('inicio: lo guardado un momento no se queda viejo', () => {
  it('un repositorio que se acaba de pasar a Minigit sale ya en Minigit aunque la lista del servicio se guarde', async () => {
    const t = createTestApp();
    t.api.repositories['uno'] = [repo('uno', 'yo-uno/web')];
    assert.equal((await t.app.projects.list({})).repositories[0]!.mirror, null);
    await t.app.registerMirror.execute({ name: 'web', targets: [{ platform: 'uno', remote: 'https://uno.example/yo-uno/web.git' }, { platform: 'dos', remote: 'https://dos.example/yo-dos/web.git' }] });
    const v = await t.app.projects.list({});
    assert.equal(t.api.calls.filter((c) => c.startsWith('list:uno')).length, 1, 'sin volver a preguntar');
    assert.equal(v.repositories[0]!.mirror, 'web');
  });
});

describe('inicio: ocultar repositorios', () => {
  it('se guarda en Minigit, se ve en la lista y se puede deshacer; datos raros se rechazan', async () => {
    const t = createTestApp();
    t.api.repositories['uno'] = [repo('uno', 'curso/a'), repo('uno', 'curso/b'), repo('uno', 'empresa/sgi')];
    await t.app.projects.setHidden({ remotes: ['https://uno.example/curso/a.git', 'https://uno.example/curso/b.git'], hidden: true });
    let v = await t.app.projects.list({});
    assert.deepEqual(v.repositories.map((r) => [r.fullName, r.hidden]), [['curso/a', true], ['curso/b', true], ['empresa/sgi', false]]);
    await t.app.projects.setHidden({ remotes: ['https://uno.example/curso/b.git'], hidden: false });
    v = await t.app.projects.list({});
    assert.deepEqual(v.repositories.filter((r) => r.hidden).map((r) => r.fullName), ['curso/a']);
    for (const remotes of [[], [''], Array.from({ length: 1001 }, (_, i) => `r${i}`)]) {
      await assert.rejects(t.app.projects.setHidden({ remotes, hidden: true }), (e: any) => e.kind === 'validation');
    }
  });
});
