import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { LocalIdentityUseCase } from '../../src/application/use-cases/local-identity.ts';
import { createTestApp, MemoryIdentityStore } from '../support/fakes.ts';

const kind = (k: string) => (e: unknown) => (e as { kind?: string }).kind === k;

// Con qué nombre y correo firma git los commits en este equipo, con dobles.
describe('identidad de git de este equipo', () => {
  let t: ReturnType<typeof createTestApp>;
  const id = () => t.app.localIdentity;

  beforeEach(() => {
    t = createTestApp();
  });

  it('da la identidad y la cambia, con datos válidos', async () => {
    assert.deepEqual(await id().get(), { name: 'Ana', email: 'ana@x' });
    assert.deepEqual(await id().set({ name: ' Ana García ', email: 'ana@casa.example' }), { name: 'Ana García', email: 'ana@casa.example' });
    for (const bad of [{ name: '', email: 'a@b' }, { name: 'Ana', email: 'sin-arroba' }, { name: 'Ana\n[core]', email: 'a@b' }, { name: 'Ana', email: 'a@b"x' }]) {
      await assert.rejects(id().set(bad), kind('validation'), JSON.stringify(bad));
    }
  });

  it('sin Minigit en local, no existe', async () => {
    const off = new LocalIdentityUseCase({ enabled: false, store: new MemoryIdentityStore() });
    await assert.rejects(off.get(), kind('not_found'));
    await assert.rejects(off.set({ name: 'Ana', email: 'a@b' }), kind('not_found'));
  });
});
