import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { createTestApp, TARGETS } from '../support/fakes.ts';

const kind = (k: string) => (e: unknown) => (e as { kind?: string }).kind === k;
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

// Cuentas, sus repositorios y convertir uno en espejo, con dobles.
describe('cuentas', () => {
  let t: ReturnType<typeof createTestApp>;

  beforeEach(() => {
    t = createTestApp();
  });

  it('cada conector con su cuenta; un token que falla lo dice sin romper las demás', async () => {
    t.api.withoutToken.add('tres');
    t.api.failing.add('dos');
    const accounts = await t.app.listAccounts.execute();
    assert.deepEqual(
      accounts.map((a) => [a.platform, a.automate, a.account?.login ?? null, a.error]),
      [
        ['uno', true, 'yo-uno', null],
        ['dos', true, null, 'token caducado'],
        ['tres', false, null, null],
      ],
    );
  });

  it('dice qué permisos le faltan a cada token y cómo se arregla; si no se sabe o el token falla, nada', async () => {
    t.api.failing.add('dos');
    const missing = { missing: [{ name: 'workflow', why: 'Sin él no se replican los workflows.', feature: null }], howToFix: 'Márcalo en la web del servicio.' };
    t.api.permissions['uno'] = missing;
    t.api.permissions['dos'] = missing;
    const accounts = await t.app.listAccounts.execute();
    assert.deepEqual(accounts.map((a) => a.permissions), [missing, null, null]);
    assert.deepEqual((await t.app.projects.list({})).accounts.find((a) => a.platform === 'uno')?.permissions, missing);
  });

  it('los repositorios de una cuenta, con el espejo que ya usa cada uno', async () => {
    await t.app.registerMirror.execute({ name: 'proyecto', targets: TARGETS });
    t.api.repositories['uno'] = [repo('uno', 'u/proyecto'), repo('uno', 'u/otro'), repo('uno', 'x/raro', { remote: 'ftp://nada' })];
    const list = await t.app.listPlatformRepositories.execute({ platform: 'uno' });
    assert.deepEqual(
      list.map((r) => [r.fullName, r.mirror]),
      [
        ['u/proyecto', 'proyecto'],
        ['u/otro', null],
      ],
      'sin los que el conector no acepta',
    );
    assert.ok(t.api.calls.includes('list:uno:500'));
  });

  it('sin token, conector desconocido o la plataforma falla', async () => {
    t.api.withoutToken.add('tres');
    await assert.rejects(t.app.listPlatformRepositories.execute({ platform: 'tres' }), kind('validation'));
    await assert.rejects(t.app.listPlatformRepositories.execute({ platform: 'cuatro' }), kind('not_found'));
    t.api.failing.add('uno');
    await assert.rejects(t.app.listPlatformRepositories.execute({ platform: 'uno' }), kind('conflict'));
  });

  it('convertir en espejo: crea los demás repositorios, registra el espejo con el existente y migra desde él', async () => {
    t.repositories.setRemoteBranches({ main: 'a'.repeat(40) });
    const r = await t.app.adoptRepository.execute({
      platform: 'uno',
      remote: 'https://uno.example/u/viejo.git',
      name: 'viejo',
      private: true,
      targets: [{ platform: 'dos' }, { platform: 'tres', owner: 'org' }],
    });
    assert.deepEqual(r.mirror.targets.map((x) => [x.platform, x.remote]), [
      ['uno', 'https://uno.example/u/viejo.git'],
      ['dos', 'https://dos.example/yo/viejo.git'],
      ['tres', 'https://tres.example/org/viejo.git'],
    ]);
    assert.ok(!t.api.calls.some((c) => c.startsWith('repo:uno')), 'el que ya existe no se crea');
    assert.equal(r.migration.source, 'uno');
    assert.deepEqual(r.migration.branches.map((b) => [b.branch, b.status]), [['main', 'in_sync']]);
  });

  it('las copias pueden llamarse como el original, con sus mayúsculas (el espejo va en minúsculas)', async () => {
    const r = await t.app.adoptRepository.execute({ platform: 'uno', remote: 'https://uno.example/u/Perfil.git', name: 'perfil', repositoryName: 'Perfil', private: false, targets: [{ platform: 'dos' }] });
    assert.equal(r.mirror.name, 'perfil');
    assert.ok(t.api.calls.includes('repo:dos:yo/Perfil:público'), t.api.calls.join(' '));
    await assert.rejects(
      t.app.adoptRepository.execute({ platform: 'uno', remote: 'https://uno.example/u/x.git', name: 'x', repositoryName: '../x', private: true, targets: [{ platform: 'dos' }] }),
      kind('validation'),
    );
  });

  it('convertir en espejo rechaza un repositorio de otra plataforma o repetir la plataforma de origen', async () => {
    await assert.rejects(
      t.app.adoptRepository.execute({ platform: 'uno', remote: 'https://dos.example/u/x.git', name: 'x', private: true, targets: [{ platform: 'dos' }] }),
      kind('validation'),
    );
    await assert.rejects(
      t.app.adoptRepository.execute({ platform: 'uno', remote: 'https://uno.example/u/x.git', name: 'x', private: true, targets: [{ platform: 'uno' }] }),
      kind('validation'),
    );
    await assert.rejects(t.app.adoptRepository.execute({ platform: 'uno', remote: 'https://uno.example/u/x.git', name: 'x', private: true, targets: [] }), kind('validation'));
    assert.deepEqual(await t.catalog.list(), [], 'no se registra nada');
  });
});
