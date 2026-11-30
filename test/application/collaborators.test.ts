import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { createTestApp, TARGETS } from '../support/fakes.ts';

const kind = (k: string) => (e: unknown) => (e as { kind?: string }).kind === k;

// Personas con acceso a los repositorios de un espejo, con dobles.
describe('colaboradores', () => {
  let t: ReturnType<typeof createTestApp>;
  const c = () => t.app.collaborators;

  beforeEach(async () => {
    t = createTestApp();
    await t.app.registerMirror.execute({ name: 'proyecto', targets: TARGETS });
  });

  it('invita a la misma persona en todas las plataformas, con su usuario de cada una', async () => {
    const r = await c().invite({
      mirror: 'proyecto',
      permission: 'write',
      people: [
        { platform: 'uno', login: '@ana' },
        { platform: 'dos', login: 'ana-gl' },
        { platform: 'tres', login: 'ana' },
      ],
    });
    assert.deepEqual(r.map((o) => [o.platform, o.result]), [['uno', 'ok'], ['dos', 'ok'], ['tres', 'ok']]);
    assert.match(r[0]!.detail, /tiene que aceptarla/, 'en una plataforma con invitaciones');
    assert.match(r[1]!.detail, /Acceso dado a ana-gl/);
    assert.deepEqual(t.api.calls.filter((x) => x.startsWith('add')), ['add:uno:ana:write', 'add:dos:ana-gl:write', 'add:tres:ana:write']);
    const list = await c().list({ mirror: 'proyecto' });
    assert.deepEqual(list.platforms.map((p) => [p.platform, p.members.map((m) => m.login), p.invitations.map((i) => i.login)]), [
      ['uno', [], ['ana']],
      ['dos', ['ana-gl'], []],
      ['tres', ['ana'], []],
    ]);
  });

  it('una plataforma que falla no impide las demás; sin token, lo dice', async () => {
    t.api.failing.add('dos');
    const r = await c().invite({ mirror: 'proyecto', permission: 'read', people: [{ platform: 'uno', login: 'a' }, { platform: 'dos', login: 'a' }] });
    assert.deepEqual(r.map((o) => o.result), ['ok', 'failed']);
    t.api.withoutToken.add('tres');
    const list = await c().list({ mirror: 'proyecto' });
    assert.equal(list.platforms[1]!.error, 'sin permiso');
    assert.match(list.platforms[2]!.error ?? '', /Sin token/);
  });

  it('quita a una persona y cancela una invitación', async () => {
    await c().invite({ mirror: 'proyecto', permission: 'admin', people: [{ platform: 'uno', login: 'ana' }, { platform: 'dos', login: 'ana' }] });
    await c().remove({ mirror: 'proyecto', platform: 'dos', login: 'ana' });
    await c().cancelInvitation({ mirror: 'proyecto', platform: 'uno', id: '1' });
    const list = await c().list({ mirror: 'proyecto' });
    assert.deepEqual(list.platforms[0]!.invitations, []);
    assert.deepEqual(list.platforms[1]!.members, []);
    await assert.rejects(c().remove({ mirror: 'proyecto', platform: 'dos', login: 'nadie' }), kind('conflict'));
  });

  it('rechaza usuarios y permisos no válidos, plataformas ajenas o repetidas', async () => {
    const invite = (people: { platform: string; login: string }[], permission = 'write') => c().invite({ mirror: 'proyecto', permission, people });
    for (const login of ['', '../x', 'a b', 'a/b', '-x', 'x'.repeat(101)]) await assert.rejects(invite([{ platform: 'uno', login }]), kind('validation'), login);
    await assert.rejects(invite([{ platform: 'uno', login: 'a' }], 'owner'), kind('validation'));
    await assert.rejects(invite([{ platform: 'cuatro', login: 'a' }]), kind('validation'));
    await assert.rejects(invite([{ platform: 'uno', login: 'a' }, { platform: 'uno', login: 'b' }]), kind('validation'));
    await assert.rejects(invite([]), kind('validation'));
    await assert.rejects(c().cancelInvitation({ mirror: 'proyecto', platform: 'uno', id: '../1' }), kind('validation'));
    assert.ok(!t.api.calls.some((x) => x.startsWith('add')));
  });
});
