import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { CredentialVault, DpapiKeyStore, FileKeyStore, type KeyStore, systemKeyStores } from '../../src/infrastructure/out/vault/vault.ts';

const broken: KeyStore = {
  protection: 'keychain',
  load: async () => {
    throw new Error('sin llavero');
  },
  save: async () => {
    throw new Error('sin llavero');
  },
};

// Credenciales cifradas en la carpeta de datos, con la clave en el almacén del sistema.
describe('almacén de credenciales', () => {
  let tmp: string;
  let n = 0;
  const dir = () => path.join(tmp, `v${n++}`);

  before(async () => {
    tmp = await mkdtemp(path.join(tmpdir(), 'minigit vault '));
  });
  after(() => rm(tmp, { recursive: true, force: true }));

  it('guarda y lee; en el disco no hay nada en claro', async () => {
    const d = dir();
    const vault = new CredentialVault(d, [new FileKeyStore(d)]);
    assert.deepEqual(await vault.read(), {});
    assert.equal(await vault.protection(), null);
    await vault.write({ GITHUB_TOKEN: 'ghp_secreto_muy_largo', FORGEJO_USER: 'ana' });
    assert.deepEqual(await vault.read(), { GITHUB_TOKEN: 'ghp_secreto_muy_largo', FORGEJO_USER: 'ana' });
    assert.equal(await vault.protection(), 'file');
    const raw = await readFile(path.join(d, 'credentials.enc'), 'utf8');
    assert.ok(!raw.includes('ghp_secreto') && !raw.includes('ana'), 'cifrado');
    await vault.write({});
    assert.deepEqual(await vault.read(), {});
  });

  it('si el almacén preferido no funciona, usa el siguiente y lo recuerda', async () => {
    const d = dir();
    const vault = new CredentialVault(d, [broken, new FileKeyStore(d)]);
    await vault.write({ A: '1' });
    assert.equal(await vault.protection(), 'file');
    assert.deepEqual(await new CredentialVault(d, [broken, new FileKeyStore(d)]).read(), { A: '1' });
  });

  it('un archivo manipulado, sin clave o de otro almacén da un error claro, y se puede empezar de nuevo', async () => {
    const d = dir();
    const vault = new CredentialVault(d, [new FileKeyStore(d)]);
    await vault.write({ A: '1' });
    const file = path.join(d, 'credentials.enc');
    const data = JSON.parse(await readFile(file, 'utf8'));
    await writeFile(file, JSON.stringify({ ...data, data: Buffer.from('otra cosa').toString('base64') }));
    await assert.rejects(vault.read(), /No se pudieron descifrar/);
    await writeFile(file, '{"v":1}');
    await assert.rejects(vault.read(), /dañado/);
    await writeFile(file, JSON.stringify({ ...data, protection: 'keychain' }));
    await assert.rejects(vault.read(), /no está disponible/);
    await vault.reset();
    await vault.write({ B: '2' });
    assert.deepEqual(await vault.read(), { B: '2' });
    await rm(path.join(d, 'vault.key'));
    await assert.rejects(vault.read(), /Falta la clave/);
    // Escribir de nuevo crea otra clave: no se queda bloqueado.
    await vault.write({ C: '3' });
    assert.deepEqual(await vault.read(), { C: '3' });
  });

  it('el orden de almacenes de cada sistema acaba en el de archivo', () => {
    for (const p of ['win32', 'darwin', 'linux'] as const) {
      const stores = systemKeyStores('/x', p);
      assert.equal(stores.at(-1)!.protection, 'file');
      assert.equal(stores.length, 2);
    }
    assert.equal(systemKeyStores('/x', 'win32')[0]!.protection, 'dpapi');
  });

  it('Windows: DPAPI de verdad, con una clave que solo descifra este usuario', { skip: process.platform !== 'win32' && 'solo en Windows' }, async () => {
    const d = dir();
    const vault = new CredentialVault(d, [new DpapiKeyStore(d), new FileKeyStore(d)]);
    await vault.write({ GITLAB_TOKEN: 'glpat-secreto' });
    assert.equal(await vault.protection(), 'dpapi');
    assert.deepEqual(await new CredentialVault(d, systemKeyStores(d, 'win32')).read(), { GITLAB_TOKEN: 'glpat-secreto' });
    const key = await readFile(path.join(d, 'vault.key.dpapi'), 'utf8');
    assert.ok(key.length > 100, 'la clave va protegida, no en claro');
  });
});
