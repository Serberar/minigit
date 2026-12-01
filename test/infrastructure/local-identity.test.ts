import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { GitLocalIdentity } from '../../src/infrastructure/out/git/local-identity.ts';

// La identidad global con git de verdad, siempre en una configuración temporal (nunca la del usuario).
describe('identidad de git en este equipo', () => {
  let tmp: string;
  let gitConfig: string;

  before(async () => {
    tmp = await mkdtemp(path.join(tmpdir(), 'minigit identidad '));
    gitConfig = path.join(tmp, 'gitconfig');
    await writeFile(gitConfig, '[user]\n\tname = Ana\n\temail = ana@example.invalid\n[core]\n\tautocrlf = false\n');
  });

  after(() => rm(tmp, { recursive: true, force: true }));

  it('lee y cambia la identidad global sin tocar el resto de la configuración', async () => {
    const store = new GitLocalIdentity({ gitConfig });
    assert.deepEqual(await store.globalIdentity(), { name: 'Ana', email: 'ana@example.invalid' });
    await store.setGlobalIdentity({ name: 'Ana García', email: 'ana@casa.example' });
    assert.deepEqual(await store.globalIdentity(), { name: 'Ana García', email: 'ana@casa.example' });
    assert.match(await readFile(gitConfig, 'utf8'), /autocrlf = false/);
  });

  it('sin configuración, campos vacíos; guardar la crea', async () => {
    const store = new GitLocalIdentity({ gitConfig: path.join(tmp, 'nueva') });
    assert.deepEqual(await store.globalIdentity(), { name: '', email: '' });
    await store.setGlobalIdentity({ name: 'Ana', email: 'ana@x.example' });
    assert.deepEqual(await store.globalIdentity(), { name: 'Ana', email: 'ana@x.example' });
  });
});
