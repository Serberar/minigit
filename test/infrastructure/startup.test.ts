import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { hostname, tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { acquireDataLock } from '../../src/infrastructure/config/data-lock.ts';
import { checkTools } from '../../src/infrastructure/config/tools.ts';

const fast = { staleMs: 2_000, heartbeatMs: 200, waitMs: 300 };

describe('arranque', () => {
  let tmp: string;
  let n = 0;
  const dir = () => path.join(tmp, `datos-${n++}`);
  const writeLock = async (d: string, info: object, ageMs = 0) => {
    const file = path.join(d, 'minigit.lock');
    await writeFile(file, JSON.stringify(info));
    const when = new Date(Date.now() - ageMs);
    await utimes(file, when, when);
  };

  before(async () => {
    tmp = await mkdtemp(path.join(tmpdir(), 'minigit arranque '));
  });

  after(() => rm(tmp, { recursive: true, force: true }));

  it('un Minigit vivo (con latido) impide que otro use la misma carpeta de datos', async () => {
    const d = dir();
    const first = await acquireDataLock(d, fast);
    await assert.rejects(acquireDataLock(d, { ...fast, pid: process.pid + 7 }), /ya hay otro Minigit/);
    first.release();
    assert.ok(!existsSync(path.join(d, 'minigit.lock')));
  });

  it('el latido mantiene vivo el bloqueo más allá del tiempo de caducidad', async () => {
    const d = dir();
    const first = await acquireDataLock(d, { staleMs: 600, heartbeatMs: 100, waitMs: 0 });
    await new Promise((resolve) => setTimeout(resolve, 900));
    await assert.rejects(acquireDataLock(d, { staleMs: 600, waitMs: 0, host: 'otro-equipo' }), /ya hay otro Minigit/);
    first.release();
  });

  it('se recupera de bloqueos abandonados', async () => {
    // Sin latido desde hace rato (por ejemplo, otro contenedor que murió).
    let d = dir();
    await (await import('node:fs/promises')).mkdir(d, { recursive: true });
    await writeLock(d, { pid: 1, host: 'contenedor-viejo', id: 'x' }, 60_000);
    (await acquireDataLock(d, fast)).release();

    // Mismo equipo y mismo PID: el proceso anterior era "este" antes de reiniciar (PID 1 en un contenedor).
    d = dir();
    await (await import('node:fs/promises')).mkdir(d, { recursive: true });
    await writeLock(d, { pid: process.pid, host: hostname(), id: 'x' });
    (await acquireDataLock(d, fast)).release();

    // Mismo equipo y un PID que ya no existe.
    d = dir();
    await (await import('node:fs/promises')).mkdir(d, { recursive: true });
    await writeLock(d, { pid: 2147483646, host: hostname(), id: 'x' });
    (await acquireDataLock(d, fast)).release();
  });

  it('espera a que caduque un bloqueo que deja de latir', async () => {
    const d = dir();
    await (await import('node:fs/promises')).mkdir(d, { recursive: true });
    await writeLock(d, { pid: 1, host: 'otro-equipo', id: 'x' }, 1_500);
    const t0 = Date.now();
    (await acquireDataLock(d, { staleMs: 2_000, waitMs: 3_000 })).release();
    assert.ok(Date.now() - t0 >= 300, 'esperó');
  });

  it('sin git no arranca; sin curl avisa', () => {
    const onlyNode = { PATH: path.dirname(process.execPath), SystemRoot: process.env['SystemRoot'] ?? '' };
    assert.throws(() => checkTools(onlyNode), /no encuentra git/);
    assert.ok(Array.isArray(checkTools().warnings));
  });
});
