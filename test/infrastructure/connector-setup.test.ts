import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ConnectorRegistry } from '../../src/infrastructure/out/connectors/connector-registry.ts';
import { type CredentialStore, StoredConnectorSetup } from '../../src/infrastructure/out/connectors/setup.ts';

class MemoryStore implements CredentialStore {
  values: Record<string, string> = {};
  writes = 0;
  failRead: string | null = null;
  async read() {
    if (this.failRead) throw new Error(this.failRead);
    return { ...this.values };
  }
  async write(values: Readonly<Record<string, string>>) {
    this.writes++;
    this.values = { ...values };
  }
  async protection() {
    return this.writes ? 'dpapi' : null;
  }
  async reset() {
    this.values = {};
  }
}

async function open(store: MemoryStore, env: NodeJS.ProcessEnv = {}) {
  const { setup, connectors } = await StoredConnectorSetup.open({ store, env });
  const registry = new ConnectorRegistry(connectors);
  return { setup: setup(registry), registry };
}

// Cuentas guardadas con los conectores de verdad: se aplican al momento, sin reiniciar.
describe('cuentas guardadas en este equipo', () => {
  it('una cuenta guardada se pone en marcha al momento, y una extra con su nombre', async () => {
    const store = new MemoryStore();
    const { setup, registry } = await open(store);
    assert.equal(registry.list().find((c) => c.id === 'github')!.configured, false);
    assert.equal(await setup.save('github', null, { TOKEN: 'ghp_1' }, []), 'github');
    assert.equal(registry.list().find((c) => c.id === 'github')!.configured, true);
    assert.deepEqual(registry.secrets(), ['ghp_1'], 'el registro oculta el token nuevo');
    assert.equal(await setup.save('gitlab', 'trabajo', { TOKEN: 'glpat-2', URL: 'https://git.empresa.example' }, []), 'gitlab-trabajo');
    assert.ok(registry.accepts('gitlab-trabajo', 'https://git.empresa.example/equipo/web.git'));
    assert.deepEqual(store.values, { GITHUB_TOKEN: 'ghp_1', GITLAB_TOKEN_TRABAJO: 'glpat-2', GITLAB_URL_TRABAJO: 'https://git.empresa.example' });
    assert.deepEqual(await setup.accounts(), [
      { family: 'github', account: null, connector: 'github', values: {}, secretsSet: ['TOKEN'] },
      { family: 'gitlab', account: 'trabajo', connector: 'gitlab-trabajo', values: { URL: 'https://git.empresa.example' }, secretsSet: ['TOKEN'] },
    ]);
  });

  it('lo que no deja crear los conectores no se guarda ni cambia nada', async () => {
    const store = new MemoryStore();
    const { setup, registry } = await open(store);
    await setup.save('forgejo', null, { USER: 'ana', TOKEN: 't' }, []);
    const before = registry.list();
    await assert.rejects(setup.save('forgejo', null, { URL: 'esto no es una url' }, []), /no válida/);
    assert.deepEqual(registry.list(), before);
    assert.equal(store.writes, 1);
    await assert.rejects(setup.save('github', 'mal nombre', { TOKEN: 'x' }, []), /no válido/);
  });

  it('quitar una cuenta la quita del registro; vaciar un campo lo quita', async () => {
    const store = new MemoryStore();
    const { setup, registry } = await open(store);
    await setup.save('github', 'casa', { TOKEN: 'a', URL: 'https://ghe.example' }, []);
    await setup.save('github', 'casa', { URL: '' }, []);
    assert.deepEqual(store.values, { GITHUB_TOKEN_CASA: 'a' });
    await setup.remove('github', 'casa');
    assert.ok(!registry.list().some((c) => c.id === 'github-casa'));
    assert.deepEqual(store.values, {});
  });

  it('al arrancar usa lo guardado (que manda sobre el entorno); si no se puede leer, arranca igual y lo dice', async () => {
    const store = new MemoryStore();
    store.values = { GITHUB_TOKEN: 'guardado' };
    const ok = await open(store, { GITHUB_TOKEN: 'entorno', GITLAB_TOKEN: 'del-entorno' });
    assert.deepEqual([...ok.registry.secrets()].sort(), ['del-entorno', 'guardado']);
    assert.equal(ok.setup.problem(), null);
    store.failRead = 'Falta la clave para descifrar las credenciales guardadas: vuelve a introducirlas.';
    const failed = await open(store, { GITLAB_TOKEN: 'del-entorno' });
    assert.match(failed.setup.problem()!, /Falta la clave/);
    assert.deepEqual(failed.registry.secrets(), ['del-entorno']);
    store.failRead = null;
    store.values = { GITLAB_URL: 'no es url' };
    const bad = await open(store);
    assert.match(bad.setup.problem()!, /no valen/);
    assert.equal(bad.setup.blocked(), null, 'se pueden leer: se corrigen encima, sin perder nada');
    assert.deepEqual(store.values, { GITLAB_URL: 'no es url' });
    // Mientras siga mal, guardar otra cosa lo dice; corregirlo lo arregla.
    await assert.rejects(bad.setup.save('github', null, { TOKEN: 'x' }, []), /no válida: no es url/);
    await bad.setup.save('gitlab', null, { URL: 'https://gitlab.empresa.example' }, []);
    assert.equal(bad.setup.problem(), null);
  });

  it('si al arrancar no se pudo leer lo guardado, no deja guardar encima hasta que se pueda leer o se empiece de nuevo', async () => {
    const store = new MemoryStore();
    store.values = { GITHUB_TOKEN: 'el-bueno', GITLAB_TOKEN: 'otro-bueno' };
    store.failRead = 'No se pudieron descifrar las credenciales guardadas.';
    const { setup: s1, connectors } = await StoredConnectorSetup.open({ store, env: {}, attempts: 2, retryDelayMs: 1 });
    const registry = new ConnectorRegistry(connectors);
    const setup = s1(registry);
    assert.match(setup.blocked()!, /borraría/);
    await assert.rejects(setup.save('forgejo', null, { USER: 'u', TOKEN: 't' }, []), /borraría/);
    assert.deepEqual(store.values, { GITHUB_TOKEN: 'el-bueno', GITLAB_TOKEN: 'otro-bueno' }, 'no se ha perdido nada');
    // Si ya se puede leer, se usa lo guardado y se guarda encima sin perderlo.
    store.failRead = null;
    await setup.save('forgejo', null, { USER: 'u', TOKEN: 't' }, []);
    assert.deepEqual(Object.keys(store.values).sort(), ['FORGEJO_TOKEN', 'FORGEJO_USER', 'GITHUB_TOKEN', 'GITLAB_TOKEN']);
    assert.equal(setup.blocked(), null);
    assert.deepEqual([...registry.secrets()].sort(), ['el-bueno', 'otro-bueno', 't']);
    // Empezar de nuevo borra lo guardado y deja solo el entorno.
    await setup.reset();
    assert.deepEqual(store.values, {});
    assert.deepEqual(registry.secrets(), []);
  });

  it('un reintento al arrancar salva un fallo pasajero del almacén', async () => {
    const store = new MemoryStore();
    store.values = { GITHUB_TOKEN: 'a' };
    let fails = 1;
    const flaky: CredentialStore = { ...store, read: async () => (fails-- > 0 ? Promise.reject(new Error('PowerShell tardó')) : { ...store.values }), write: store.write.bind(store), protection: store.protection.bind(store), reset: store.reset.bind(store) };
    const { setup, connectors } = await StoredConnectorSetup.open({ store: flaky, env: {}, attempts: 3, retryDelayMs: 1 });
    assert.equal(setup(new ConnectorRegistry(connectors)).problem(), null);
  });

  it('no deja cambiar el servidor si los espejos que usan la cuenta dejarían de funcionar', async () => {
    const store = new MemoryStore();
    const { setup } = await open(store);
    await setup.save('gitlab', 'trabajo', { TOKEN: 't', URL: 'https://git.empresa.example' }, []);
    const remote = 'https://git.empresa.example/equipo/web.git';
    await assert.rejects(setup.save('gitlab', 'trabajo', { URL: 'https://otro.example' }, [remote]), /dejarían de funcionar/);
    assert.equal(store.values['GITLAB_URL_TRABAJO'], 'https://git.empresa.example', 'sin cambios');
    await setup.save('gitlab', 'trabajo', { TOKEN: 'nuevo' }, [remote]);
    assert.equal(store.values['GITLAB_TOKEN_TRABAJO'], 'nuevo');
  });

  it('dos cambios a la vez no se pisan', async () => {
    const store = new MemoryStore();
    const { setup } = await open(store);
    await Promise.all([setup.save('github', null, { TOKEN: 'a' }, []), setup.save('gitlab', null, { TOKEN: 'b' }, []), setup.save('forgejo', null, { USER: 'u', TOKEN: 'c' }, [])]);
    assert.deepEqual(Object.keys(store.values).sort(), ['FORGEJO_TOKEN', 'FORGEJO_USER', 'GITHUB_TOKEN', 'GITLAB_TOKEN']);
  });
});
