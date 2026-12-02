import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { JsonDeleteKey } from '../../src/infrastructure/out/persistence/json-delete-key.ts';

describe('clave para borrar en disco', () => {
  let dir: string;
  after(() => rm(dir, { recursive: true, force: true }));

  it('guarda solo la huella con sal y la comprueba', async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'minigit clave '));
    const keys = new JsonDeleteKey(dir);
    assert.equal(await keys.isSet(), false);
    assert.equal(await keys.verify(''), false);
    await keys.set('Fecha de la abuela 1932');
    const text = await readFile(path.join(dir, 'delete-key.json'), 'utf8');
    assert.ok(!text.includes('abuela'), 'la clave no se guarda tal cual');
    assert.equal(await keys.isSet(), true);
    assert.equal(await new JsonDeleteKey(dir).verify('Fecha de la abuela 1932'), true);
    assert.equal(await keys.verify('fecha de la abuela 1932'), false);
    await keys.set('Fecha de la abuela 1932');
    assert.notEqual(await readFile(path.join(dir, 'delete-key.json'), 'utf8'), text, 'sal nueva cada vez');
  });
});
