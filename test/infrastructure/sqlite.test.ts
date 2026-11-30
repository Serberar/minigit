import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { MirrorCatalog } from '../../src/application/ports/out/mirror-catalog.ts';
import type { SyncRecordStore } from '../../src/application/ports/out/sync-record-store.ts';
import { Mirror } from '../../src/domain/mirror.ts';
import { platformId } from '../../src/domain/platform.ts';
import { SyncRecord } from '../../src/domain/sync-record.ts';
import { branchName, commitSha, mirrorName } from '../../src/domain/values.ts';
import { JsonMirrorCatalog } from '../../src/infrastructure/out/persistence/json-mirror-catalog.ts';
import { JsonSyncRecordStore } from '../../src/infrastructure/out/persistence/json-sync-record-store.ts';
import { SqliteDatabase } from '../../src/infrastructure/out/sqlite/database.ts';
import { openSqliteStorage } from '../../src/infrastructure/out/sqlite/open-storage.ts';
import { ACTIVITY_KEEP, SqliteActivityLog } from '../../src/infrastructure/out/sqlite/sqlite-activity-log.ts';
import { SqliteMirrorCatalog, SqliteSyncRecordStore } from '../../src/infrastructure/out/sqlite/sqlite-stores.ts';

const mirror = (name: string) =>
  Mirror.create({
    name,
    targets: [
      { platform: 'uno', remote: `https://uno.example/u/${name}.git` },
      { platform: 'dos', remote: `https://dos.example/u/${name}.git` },
    ],
    createdAt: new Date('2026-01-01T00:00:00Z'),
  });
const record = (m: string, b: string, sha = 'a') =>
  SyncRecord.start(mirrorName(m), branchName(b)).registerPush(
    commitSha(sha.repeat(40)),
    [
      { platform: platformId('uno'), result: 'ok', detail: 'Replicado.' },
      { platform: platformId('dos'), result: 'failed', detail: 'sin red' },
    ],
    [platformId('uno'), platformId('dos')],
    new Date('2026-01-01T00:00:00Z'),
  );

let tmp: string;
let n = 0;
const dir = () => path.join(tmp, `d${n++}`);
const opened: SqliteDatabase[] = [];
const open = (dataDir: string) => {
  const storage = openSqliteStorage(dataDir);
  opened.push(storage.db);
  return storage;
};

before(async () => {
  tmp = await mkdtemp(path.join(tmpdir(), 'minigit sqlite '));
});
after(async () => {
  for (const db of opened) db.close();
  await rm(tmp, { recursive: true, force: true });
});

// El mismo contrato para los dos almacenes: la aplicación no nota cuál hay debajo.
const implementations: [string, (d: string) => { catalog: MirrorCatalog; records: SyncRecordStore }][] = [
  ['JSON', (d) => ({ catalog: new JsonMirrorCatalog(d), records: new JsonSyncRecordStore(d) })],
  [
    'SQLite',
    (d) => {
      const { db } = open(d);
      return { catalog: new SqliteMirrorCatalog(db), records: new SqliteSyncRecordStore(db) };
    },
  ],
];

for (const [label, make] of implementations) {
  describe(`almacén ${label}`, () => {
    it('guarda, lee, lista en orden de guardado y borra espejos', async () => {
      const { catalog } = make(dir());
      assert.deepEqual(await catalog.list(), []);
      await catalog.save(mirror('b'));
      await catalog.save(mirror('a'));
      await catalog.save(mirror('b'));
      assert.deepEqual((await catalog.list()).map((m) => m.name), ['a', 'b'], 'el último guardado va al final');
      assert.equal((await catalog.get(mirrorName('a')))?.targets[1]?.remote, 'https://dos.example/u/a.git');
      assert.equal(await catalog.get(mirrorName('nada')), null);
      await catalog.remove(mirrorName('a'));
      assert.deepEqual((await catalog.list()).map((m) => m.name), ['b']);
    });

    it('guarda y lee el estado de cada rama, por espejo', async () => {
      const { records } = make(dir());
      await records.save(record('m', 'main'));
      await records.save(record('m', 'tema'));
      await records.save(record('otro', 'main'));
      await records.save(record('m', 'main', 'b'));
      const main = await records.get(mirrorName('m'), branchName('main'));
      assert.equal(main?.pending?.commit, 'b'.repeat(40));
      assert.deepEqual(main?.pending?.failed, ['dos']);
      assert.deepEqual((await records.listFor(mirrorName('m'))).map((r) => r.branch), ['tema', 'main']);
      await records.remove(mirrorName('m'), branchName('tema'));
      assert.deepEqual((await records.listFor(mirrorName('m'))).map((r) => r.branch), ['main']);
      await records.removeFor(mirrorName('m'));
      assert.deepEqual(await records.listFor(mirrorName('m')), []);
      assert.equal((await records.listFor(mirrorName('otro'))).length, 1);
    });

    it('cien guardados a la vez no pierden ninguno', async () => {
      const { records } = make(dir());
      await Promise.all(Array.from({ length: 100 }, (_, i) => records.save(record('m', `r${i}`))));
      assert.equal((await records.listFor(mirrorName('m'))).length, 100);
    });
  });
}

describe('SQLite', () => {
  it('conserva los datos al volver a abrir', async () => {
    const d = dir();
    const first = open(d);
    await new SqliteMirrorCatalog(first.db).save(mirror('x'));
    first.db.close();
    const second = open(d);
    assert.deepEqual((await new SqliteMirrorCatalog(second.db).list()).map((m) => m.name), ['x']);
  });

  it('una fila dañada da un error de datos dañados que dice cuál', async () => {
    const d = dir();
    const { db } = open(d);
    db.run("INSERT INTO mirrors (seq, name, snapshot) VALUES (1, 'roto', '{\"name\":\"ROTO\"}')");
    await assert.rejects(new SqliteMirrorCatalog(db).list(), /Datos dañados: minigit.db, espejo roto/);
  });

  it('no abre una base de una versión más nueva de Minigit', async () => {
    const d = dir();
    open(d).db.close();
    const raw = new DatabaseSync(path.join(d, 'minigit.db'));
    raw.exec('PRAGMA user_version = 99');
    raw.close();
    assert.throws(() => openSqliteStorage(d), /versión más nueva/);
  });
});

describe('paso de JSON a SQLite', () => {
  const withJson = async () => {
    const d = dir();
    const catalog = new JsonMirrorCatalog(d);
    const records = new JsonSyncRecordStore(d);
    await catalog.save(mirror('uno'));
    await catalog.save(mirror('dos'));
    await records.save(record('uno', 'main'));
    await records.save(record('dos', 'main', 'c'));
    return d;
  };

  it('pasa todo de una vez, deja los JSON como .migrado y no lo repite', async () => {
    const d = await withJson();
    const before = await readFile(path.join(d, 'mirrors.json'), 'utf8');
    const first = open(d);
    assert.deepEqual(first.imported, { mirrors: 2, records: 2 });
    assert.deepEqual((await new SqliteMirrorCatalog(first.db).list()).map((m) => m.name), ['uno', 'dos']);
    assert.equal((await new SqliteSyncRecordStore(first.db).get(mirrorName('dos'), branchName('main')))?.pending?.commit, 'c'.repeat(40));
    assert.ok(!existsSync(path.join(d, 'mirrors.json')));
    assert.equal(await readFile(path.join(d, 'mirrors.json.migrado'), 'utf8'), before, 'el JSON se conserva intacto');
    first.db.close();
    assert.equal(open(d).imported, null, 'la segunda vez ya no hay nada que pasar');
  });

  it('si se paró después de renombrar los JSON y antes de la base, lo rehace desde los .migrado', async () => {
    const d = await withJson();
    open(d).db.close();
    await rm(path.join(d, 'minigit.db'));
    // Y quedó una base a medias de un intento anterior.
    await writeFile(path.join(d, 'minigit.db.importando'), 'basura');
    const again = open(d);
    assert.deepEqual(again.imported, { mirrors: 2, records: 2 });
    assert.ok(!existsSync(path.join(d, 'minigit.db.importando')));
  });

  it('un JSON dañado no se pasa a medias: no crea la base ni toca los JSON', async () => {
    const d = await withJson();
    await writeFile(path.join(d, 'sync-records.json'), JSON.stringify({ records: [{ mirror: 'uno', branch: '../x' }] }));
    assert.throws(() => openSqliteStorage(d), /no se pueden pasar los datos a SQLite: sync-records.json, rama 1/);
    assert.ok(!existsSync(path.join(d, 'minigit.db')));
    assert.ok(existsSync(path.join(d, 'mirrors.json')));
    await writeFile(path.join(d, 'sync-records.json'), '{ no es json');
    assert.throws(() => openSqliteStorage(d), /no es JSON válido/);
  });

  it('sin datos anteriores, empieza con una base vacía', async () => {
    const { db, imported } = open(dir());
    assert.equal(imported, null);
    assert.equal(db.version, 2);
  });
});

describe('registro de actividad en SQLite', () => {
  const entry = (n: number, mirror: string | null = 'm') => ({ at: new Date(Date.UTC(2026, 0, 1, 0, n)), kind: 'issue' as const, mirror, summary: `e${n}`, result: 'ok' as const, details: [] });

  it('lista lo más reciente primero, por espejo y antes de una fecha', async () => {
    const log = new SqliteActivityLog(open(dir()).db);
    for (let n = 0; n < 5; n++) await log.record(entry(n, n % 2 ? 'otro' : 'm'));
    assert.deepEqual((await log.list({ limit: 3 })).map((e) => e.summary), ['e4', 'e3', 'e2']);
    assert.deepEqual((await log.list({ mirror: 'otro', limit: 10 })).map((e) => e.summary), ['e3', 'e1']);
    assert.deepEqual((await log.list({ before: entry(2).at, limit: 10 })).map((e) => e.summary), ['e1', 'e0']);
    assert.ok((await log.list({ limit: 1 }))[0]!.at instanceof Date);
  });

  it('guarda como mucho las últimas entradas', async () => {
    const { db } = open(dir());
    const log = new SqliteActivityLog(db);
    for (let n = 0; n < 5; n++) await log.record(entry(n));
    // Como si entre la cuarta y la quinta hubiera habido ACTIVITY_KEEP entradas más.
    db.run('UPDATE activity SET id = id + ? WHERE id = 5', ACTIVITY_KEEP);
    await log.record(entry(9));
    assert.deepEqual((await log.list({ limit: 10 })).map((e) => e.summary), ['e9', 'e4'], 'las cuatro primeras quedan fuera del límite');
  });

  it('una base del esquema anterior se actualiza sola al abrirla', async () => {
    const d = dir();
    open(d).db.close();
    const raw = new DatabaseSync(path.join(d, 'minigit.db'));
    raw.exec('DROP TABLE activity; DROP INDEX IF EXISTS activity_mirror; PRAGMA user_version = 1');
    raw.close();
    const { db } = open(d);
    assert.equal(db.version, 2);
    await new SqliteActivityLog(db).record(entry(1));
  });
});
