import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import type { AdoptBatchInput, AdoptRepositoryInput, AdoptRepositoryView } from '../../src/application/ports/in/minigit.ts';
import { AdoptBatchUseCase } from '../../src/application/use-cases/adopt-batch.ts';
import { SyncRecord } from '../../src/domain/sync-record.ts';
import { branchName, mirrorName } from '../../src/domain/values.ts';
import { createTestApp } from '../support/fakes.ts';

const kind = (k: string) => (e: unknown) => (e as { kind?: string }).kind === k;
const repo = (full: string, extra: Partial<AdoptBatchInput['repos'][number]> = {}) => ({
  remote: `https://uno.example/${full}.git`,
  fullName: full,
  name: full.split('/').pop()!,
  private: true,
  ...extra,
});

// Convertir muchos repositorios en espejos de una vez. La conversión de cada uno se simula (la de verdad ya
// tiene sus pruebas); aquí se prueba la cola: orden, nombres, saltos, fallos y cancelar.
describe('convertir varios repositorios en espejos', () => {
  let t: ReturnType<typeof createTestApp>;
  let seen: AdoptRepositoryInput[];
  let failing: Set<string>;
  let partial: Set<string>;
  let gate: Promise<void> | null;
  let batch: AdoptBatchUseCase;
  let migrated: string[];
  let retried: string[];
  let retryOk: boolean;

  beforeEach(() => {
    t = createTestApp();
    seen = [];
    failing = new Set();
    partial = new Set();
    gate = null;
    migrated = [];
    const adopt = {
      execute: async (input: AdoptRepositoryInput): Promise<AdoptRepositoryView> => {
        seen.push(input);
        await gate;
        if (failing.has(input.name)) throw new Error(`No se pudo crear ${input.name} en DOS: sin permiso`);
        await t.app.registerMirror.execute({ name: input.name, targets: [{ platform: input.platform, remote: input.remote }, { platform: 'dos', remote: `https://dos.example/yo/${input.name}.git` }] });
        const ok = { platform: 'dos', label: 'DOS', result: 'ok' as const, detail: '' };
        return {
          mirror: { name: input.name, targets: [], pushUrl: '', createdAt: '', branches: [] },
          repositories: [{ platform: 'dos', label: 'DOS', remote: '', created: true }],
          webhooks: [],
          notes: [],
          migration: {
            mirror: input.name,
            source: input.platform,
            branches: [
              { mirror: input.name, branch: 'main', commit: 'a'.repeat(40), skipped: false, status: 'in_sync', base: null, outcomes: [ok] },
              { mirror: input.name, branch: 'dev', commit: 'b'.repeat(40), skipped: false, status: partial.has(input.name) ? 'pending' : 'in_sync', base: null, outcomes: [ok] },
            ],
            tags: [ok],
          },
        } as AdoptRepositoryView;
      },
    };
    const migrate = {
      execute: async (input: { mirror: string; source: string }) => {
        migrated.push(input.mirror);
        return { mirror: input.mirror, source: input.source, branches: [], tags: [] };
      },
    };
    retried = [];
    retryOk = true;
    const retry = {
      execute: async (input: { mirror: string; branch: string }) => {
        retried.push(`${input.mirror}/${input.branch}`);
        return { mirror: input.mirror, branch: input.branch, commit: 'b'.repeat(40), skipped: false, status: retryOk ? ('in_sync' as const) : ('pending' as const), base: null, outcomes: [] };
      },
    };
    const tags = { execute: async (input: { mirror: string }) => ({ mirror: input.mirror, outcomes: [{ platform: 'dos', label: 'DOS', result: 'ok' as const, detail: '' }] }) };
    batch = new AdoptBatchUseCase({ adopt, migrate, records: t.records, catalog: t.catalog, connectors: t.connectors, clock: t.clock, api: t.api, retry, tags });
  });

  it('convierte todos uno tras otro, en segundo plano, con la visibilidad y descripción de cada uno', async () => {
    assert.equal(await batch.current(), null);
    const started = await batch.start({ platform: 'uno', repos: [repo('ana/web'), repo('ana/api', { private: false, description: 'La API' })], targets: [{ platform: 'dos', owner: ' org ' }] });
    assert.deepEqual([started.status, started.total, started.label, started.targets], ['running', 2, 'UNO', ['DOS']]);
    await batch.whenIdle();
    const done = (await batch.current())!;
    assert.deepEqual([done.status, done.finished], ['done', 2]);
    assert.deepEqual(done.items.map((i) => [i.name, i.state, i.detail]), [
      ['web', 'ok', '2 ramas copiadas. Creado en DOS.'],
      ['api', 'ok', '2 ramas copiadas. Creado en DOS.'],
    ]);
    assert.deepEqual(seen.map((s) => [s.name, s.private, s.description, s.targets]), [
      ['web', true, '', [{ platform: 'dos', owner: 'org' }]],
      ['api', false, 'La API', [{ platform: 'dos', owner: 'org' }]],
    ]);
  });

  it('los archivados en su plataforma se archivan también en las copias; si no se puede, avisa sin darlo por fallido', async () => {
    await batch.start({ platform: 'uno', repos: [repo('ana/viejo', { archived: true }), repo('ana/activo')], targets: [{ platform: 'dos' }] });
    await batch.whenIdle();
    assert.deepEqual(t.api.calls.filter((c) => c.startsWith('update:')), ['update:dos:{"archived":true}'], 'solo el archivado, y solo en la copia');
    const items = (await batch.current())!.items;
    assert.equal(items[0]!.state, 'ok');
    assert.match(items[0]!.detail, /Archivado también/);
    t.api.failing.add('dos');
    await batch.start({ platform: 'uno', repos: [repo('ana/otro-viejo', { archived: true })], targets: [{ platform: 'dos' }] });
    await batch.whenIdle();
    const [item] = (await batch.current())!.items;
    assert.deepEqual([item!.state, /No se pudo archivar en DOS/.test(item!.detail)], ['warn', true]);
  });

  it('una copia que ya existía archivada se desarchiva para copiar lo que rechazó y se vuelve a archivar', async () => {
    const copy = (name: string) => `https://dos.example/yo/${name}.git`;
    const archivedCopy = (name: string) => t.api.settings.set(copy(name), { name, fullName: `yo/${name}`, private: true, description: '', archived: true, defaultBranch: 'main', webUrl: '', remote: copy(name) });
    partial.add('viejo').add('activo');
    archivedCopy('viejo');
    archivedCopy('activo');
    await batch.start({ platform: 'uno', repos: [repo('ana/viejo', { archived: true }), repo('ana/activo')], targets: [{ platform: 'dos' }] });
    await batch.whenIdle();
    const items = (await batch.current())!.items;
    const updates = t.api.calls.filter((c) => c.startsWith('update:'));
    // Original archivado: desarchivar, copiar, archivar (una vez, sin el 400 de "ya archivado"). Activo: igual.
    assert.deepEqual(updates, ['update:dos:{"archived":false}', 'update:dos:{"archived":true}', 'update:dos:{"archived":false}', 'update:dos:{"archived":true}']);
    assert.equal((await t.api.repositorySettings('dos', copy('viejo'))).archived, true);
    assert.equal((await t.api.repositorySettings('dos', copy('activo'))).archived, true);
    assert.deepEqual(items.map((i) => i.state), ['ok', 'ok']);
    assert.match(items[0]!.detail, /se desarchivó para copiar.*Archivado también en las copias/);
  });

  it('una copia ya archivada no se vuelve a archivar', async () => {
    const remote = 'https://dos.example/yo/viejo.git';
    t.api.settings.set(remote, { name: 'viejo', fullName: 'yo/viejo', private: true, description: '', archived: true, defaultBranch: 'main', webUrl: '', remote });
    await batch.start({ platform: 'uno', repos: [repo('ana/viejo', { archived: true })], targets: [{ platform: 'dos' }] });
    await batch.whenIdle();
    assert.deepEqual(t.api.calls.filter((c) => c.startsWith('update:dos')), []);
    assert.equal((await batch.current())!.items[0]!.state, 'ok');
  });

  it('salta los que ya son espejo y busca un nombre libre si el pedido está usado (también entre ellos)', async () => {
    await t.app.registerMirror.execute({ name: 'web', targets: [{ platform: 'uno', remote: 'https://uno.example/ana/web.git' }, { platform: 'dos', remote: 'https://dos.example/yo/web.git' }] });
    // Ya en marcha: con alguna rama sincronizada.
    await t.records.save(SyncRecord.start(mirrorName('web'), branchName('main')));
    await batch.start({ platform: 'uno', repos: [repo('ana/web'), repo('org/web'), repo('otra/web'), repo('x/raro', { name: 'Web Nueva!' }), repo('y/.punto', { name: '...' })], targets: [{ platform: 'dos' }] });
    await batch.whenIdle();
    const v = (await batch.current())!;
    assert.deepEqual(v.items.map((i) => [i.fullName, i.state, i.name]), [
      ['ana/web', 'skipped', 'web'],
      ['org/web', 'ok', 'org-web'],
      ['otra/web', 'ok', 'otra-web'],
      ['x/raro', 'ok', 'web-nueva'],
      ['y/.punto', 'ok', 'punto'],
    ]);
    assert.equal(v.items[0]!.detail, 'Ya es el espejo web.');
  });

  it('repetir la conversión completa los espejos que se crearon pero no llegaron a copiarse', async () => {
    await t.app.registerMirror.execute({ name: 'a-medias', targets: [{ platform: 'uno', remote: 'https://uno.example/ana/a-medias.git' }, { platform: 'dos', remote: 'https://dos.example/yo/a-medias.git' }] });
    await batch.start({ platform: 'uno', repos: [repo('ana/a-medias')], targets: [{ platform: 'dos' }] });
    await batch.whenIdle();
    const v = (await batch.current())!;
    assert.deepEqual(v.items.map((i) => [i.name, i.state]), [['a-medias', 'ok']]);
    assert.deepEqual(migrated, ['a-medias']);
    assert.deepEqual(seen, [], 'no se vuelve a crear');
    assert.match(v.items[0]!.detail, /completado: Repositorio vacío/);
  });

  it('las plataformas de destino se muestran con su nombre', async () => {
    const v = await batch.start({ platform: 'uno', repos: [repo('ana/x')], targets: [{ platform: 'dos' }, { platform: 'tres' }] });
    assert.deepEqual(v.targets, ['DOS', 'TRES']);
    await batch.whenIdle();
  });

  it('un repositorio que falla no para los demás; uno a medias queda con avisos', async () => {
    failing.add('a');
    partial.add('c');
    await batch.start({ platform: 'uno', repos: [repo('ana/a'), repo('ana/b'), repo('ana/c')], targets: [{ platform: 'dos' }] });
    await batch.whenIdle();
    const v = (await batch.current())!;
    assert.deepEqual(v.items.map((i) => i.state), ['error', 'ok', 'warn']);
    assert.match(v.items[0]!.detail, /sin permiso/);
    assert.match(v.items[2]!.detail, /1 de 2 ramas sin replicar del todo \(dev\).*se reintentará solo/);
  });

  it('solo una a la vez; cancelar termina el que está en curso y no empieza más; después se puede empezar otra', async () => {
    let open!: () => void;
    gate = new Promise((r) => (open = r));
    await batch.start({ platform: 'uno', repos: [repo('ana/a'), repo('ana/b'), repo('ana/c')], targets: [{ platform: 'dos' }] });
    await new Promise((r) => setImmediate(r));
    assert.equal((await batch.current())!.items[0]!.state, 'running');
    await assert.rejects(batch.start({ platform: 'uno', repos: [repo('ana/d')], targets: [{ platform: 'dos' }] }), kind('conflict'));
    await batch.cancel();
    open();
    await batch.whenIdle();
    const v = (await batch.current())!;
    assert.equal(v.status, 'cancelled');
    assert.deepEqual(v.items.map((i) => i.state), ['ok', 'cancelled', 'cancelled']);
    assert.equal(v.finished, 3);
    await assert.rejects(batch.cancel(), kind('conflict'), 'ya no hay nada en marcha');
    gate = null;
    await batch.start({ platform: 'uno', repos: [repo('ana/b')], targets: [{ platform: 'dos' }] });
    await batch.whenIdle();
    assert.equal((await batch.current())!.items[0]!.state, 'ok');
  });

  it('rechaza peticiones que no tienen sentido antes de empezar nada', async () => {
    const bad: [AdoptBatchInput, string][] = [
      [{ platform: 'cuatro', repos: [repo('a/b')], targets: [{ platform: 'dos' }] }, 'not_found'],
      [{ platform: 'uno', repos: [], targets: [{ platform: 'dos' }] }, 'validation'],
      [{ platform: 'uno', repos: [repo('a/b')], targets: [] }, 'validation'],
      [{ platform: 'uno', repos: [repo('a/b')], targets: [{ platform: 'uno' }] }, 'validation'],
      [{ platform: 'uno', repos: [repo('a/b')], targets: [{ platform: 'dos' }, { platform: 'dos' }] }, 'validation'],
      [{ platform: 'uno', repos: [repo('a/b')], targets: [{ platform: 'nada' }] }, 'not_found'],
      [{ platform: 'uno', repos: [{ ...repo('a/b'), remote: 'https://dos.example/a/b.git' }], targets: [{ platform: 'dos' }] }, 'validation'],
      [{ platform: 'uno', repos: [repo('a/b'), repo('a/b')], targets: [{ platform: 'dos' }] }, 'validation'],
      [{ platform: 'uno', repos: Array.from({ length: 501 }, (_, i) => repo(`a/r${i}`)), targets: [{ platform: 'dos' }] }, 'validation'],
    ];
    for (const [input, k] of bad) await assert.rejects(batch.start(input), kind(k), JSON.stringify(input).slice(0, 80));
    assert.equal(await batch.current(), null);
    assert.deepEqual(seen, []);
  });
});

// Con la conversión de verdad (la de la app, que queda en la actividad).
describe('convertir varios: con la conversión real', () => {
  it('un repositorio vacío también se convierte: el espejo queda listo para el primer push', async () => {
    const t = createTestApp();
    t.repositories.setRemoteBranches({});
    await t.app.adoptBatch.start({ platform: 'uno', repos: [repo('ana/vacio')], targets: [{ platform: 'dos' }] });
    await (t.app.adoptBatch as AdoptBatchUseCase).whenIdle();
    const v = (await t.app.adoptBatch.current())!;
    assert.deepEqual(v.items.map((i) => [i.name, i.state]), [['vacio', 'ok']]);
    assert.match(v.items[0]!.detail, /Repositorio vacío/);
  });

  it('convierte, migra y lo deja en la actividad', async () => {
    const t = createTestApp();
    t.repositories.setRemoteBranches({ main: 'a'.repeat(40) });
    await t.app.adoptBatch.start({ platform: 'uno', repos: [repo('ana/web')], targets: [{ platform: 'dos' }] });
    await (t.app.adoptBatch as AdoptBatchUseCase).whenIdle();
    const v = (await t.app.adoptBatch.current())!;
    assert.deepEqual(v.items.map((i) => [i.name, i.state]), [['web', 'ok']]);
    assert.deepEqual((await t.catalog.list()).map((m) => m.targets.map((x) => x.remote)), [['https://uno.example/ana/web.git', 'https://dos.example/yo/web.git']]);
    const activity = await t.app.listActivity.execute({});
    assert.ok(activity.items.some((i) => i.mirror === 'web'), 'en la actividad');
  });
});
