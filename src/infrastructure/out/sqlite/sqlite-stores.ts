import type { MirrorCatalog } from '../../../application/ports/out/mirror-catalog.ts';
import type { SyncRecordStore } from '../../../application/ports/out/sync-record-store.ts';
import { Mirror } from '../../../domain/mirror.ts';
import { SyncRecord } from '../../../domain/sync-record.ts';
import type { BranchName, MirrorName } from '../../../domain/values.ts';
import { restoreRow, type SqliteDatabase } from './database.ts';

interface MirrorRow {
  name: string;
  snapshot: string;
}

interface RecordRow {
  mirror: string;
  branch: string;
  snapshot: string;
}

// Espejos en SQLite. El orden es el de los JSON de antes: el último guardado va al final.
export class SqliteMirrorCatalog implements MirrorCatalog {
  readonly #db: SqliteDatabase;

  constructor(db: SqliteDatabase) {
    this.#db = db;
  }

  async get(name: MirrorName): Promise<Mirror | null> {
    const row = this.#db.get<MirrorRow>('SELECT name, snapshot FROM mirrors WHERE name = ?', name);
    return row ? restoreMirror(row) : null;
  }

  async list(): Promise<Mirror[]> {
    return this.#db.all<MirrorRow>('SELECT name, snapshot FROM mirrors ORDER BY seq').map(restoreMirror);
  }

  async save(mirror: Mirror): Promise<void> {
    const snapshot = mirror.toSnapshot();
    this.#db.transaction(() => {
      this.#db.run('DELETE FROM mirrors WHERE name = ?', snapshot.name);
      this.#db.run('INSERT INTO mirrors (seq, name, snapshot) VALUES ((SELECT coalesce(max(seq), 0) + 1 FROM mirrors), ?, ?)', snapshot.name, JSON.stringify(snapshot));
    });
  }

  async remove(name: MirrorName): Promise<void> {
    this.#db.run('DELETE FROM mirrors WHERE name = ?', name);
  }
}

export class SqliteSyncRecordStore implements SyncRecordStore {
  readonly #db: SqliteDatabase;

  constructor(db: SqliteDatabase) {
    this.#db = db;
  }

  async get(mirror: MirrorName, branch: BranchName): Promise<SyncRecord | null> {
    const row = this.#db.get<RecordRow>('SELECT mirror, branch, snapshot FROM sync_records WHERE mirror = ? AND branch = ?', mirror, branch);
    return row ? restoreRecord(row) : null;
  }

  async listFor(mirror: MirrorName): Promise<SyncRecord[]> {
    return this.#db.all<RecordRow>('SELECT mirror, branch, snapshot FROM sync_records WHERE mirror = ? ORDER BY seq', mirror).map(restoreRecord);
  }

  async save(record: SyncRecord): Promise<void> {
    const snapshot = record.toSnapshot();
    this.#db.transaction(() => {
      this.#db.run('DELETE FROM sync_records WHERE mirror = ? AND branch = ?', snapshot.mirror, snapshot.branch);
      this.#db.run(
        'INSERT INTO sync_records (mirror, branch, seq, snapshot) VALUES (?, ?, (SELECT coalesce(max(seq), 0) + 1 FROM sync_records), ?)',
        snapshot.mirror,
        snapshot.branch,
        JSON.stringify(snapshot),
      );
    });
  }

  async remove(mirror: MirrorName, branch: BranchName): Promise<void> {
    this.#db.run('DELETE FROM sync_records WHERE mirror = ? AND branch = ?', mirror, branch);
  }

  async removeFor(mirror: MirrorName): Promise<void> {
    this.#db.run('DELETE FROM sync_records WHERE mirror = ?', mirror);
  }
}

function restoreMirror(row: MirrorRow): Mirror {
  return restoreRow(`espejo ${row.name}`, row.snapshot, (s) => Mirror.restore(s));
}

function restoreRecord(row: RecordRow): SyncRecord {
  return restoreRow(`rama ${row.branch} de ${row.mirror}`, row.snapshot, (s) => SyncRecord.restore(s));
}
