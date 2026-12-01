import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { JsonHiddenRepositories } from '../../src/infrastructure/out/persistence/json-hidden-repositories.ts';

// Los repositorios ocultos en un archivo de la carpeta de datos.
describe('repositorios ocultos en disco', () => {
  let tmp: string;
  before(async () => {
    tmp = await mkdtemp(path.join(tmpdir(), 'minigit ocultos '));
  });
  after(() => rm(tmp, { recursive: true, force: true }));

  it('se guardan, se quitan y se leen de nuevo tras reiniciar; a la vez no se pisan', async () => {
    const a = new JsonHiddenRepositories(tmp);
    assert.deepEqual(await a.list(), []);
    await Promise.all([a.set(['x', 'y'], true), a.set(['z'], true)]);
    await a.set(['y'], false);
    assert.deepEqual(await new JsonHiddenRepositories(tmp).list(), ['x', 'z']);
  });

  it('un archivo con basura no rompe nada', async () => {
    const dir = path.join(tmp, 'raro');
    await (await import('node:fs/promises')).mkdir(dir);
    await writeFile(path.join(dir, 'hidden.json'), JSON.stringify({ remotes: ['ok', 3, null] }));
    assert.deepEqual(await new JsonHiddenRepositories(dir).list(), ['ok']);
  });
});
