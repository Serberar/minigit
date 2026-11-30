import { existsSync, mkdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
import path from 'node:path';
import { Mirror } from '../../../domain/mirror.ts';
import { SyncRecord } from '../../../domain/sync-record.ts';
import { SqliteDatabase } from './database.ts';

export const DATABASE_FILE = 'minigit.db';
// Archivos de la versión con JSON. Tras pasarlos a SQLite se renombran con este sufijo (no se borran).
const JSON_FILES = { mirrors: 'mirrors.json', records: 'sync-records.json' } as const;
export const MIGRATED_SUFFIX = '.migrado';

export interface OpenedStorage {
  readonly db: SqliteDatabase;
  // Lo que se pasó de los JSON en este arranque; null si no hubo nada que pasar.
  readonly imported: { readonly mirrors: number; readonly records: number } | null;
}

// Abre la base de datos de la carpeta de datos. La primera vez, si hay datos de la versión con JSON, los pasa
// a SQLite de una vez, en este orden, para que una parada a medias nunca pierda ni duplique nada:
//   1. se construye la base en un archivo aparte (si ya había uno a medias, se descarta);
//   2. los JSON pasan a llamarse *.json.migrado;
//   3. la base pasa a llamarse minigit.db.
// Si se para entre 2 y 3, al arrancar no hay base ni JSON: se vuelve a construir desde los .migrado.
export function openSqliteStorage(dataDir: string): OpenedStorage {
  mkdirSync(dataDir, { recursive: true });
  const file = path.join(dataDir, DATABASE_FILE);
  if (existsSync(file)) return { db: SqliteDatabase.open(file), imported: null };

  const source = (name: string): string | null => {
    const json = path.join(dataDir, name);
    if (existsSync(json)) return json;
    return existsSync(json + MIGRATED_SUFFIX) ? json + MIGRATED_SUFFIX : null;
  };
  const mirrorsFile = source(JSON_FILES.mirrors);
  const recordsFile = source(JSON_FILES.records);
  if (!mirrorsFile && !recordsFile) return { db: SqliteDatabase.open(file), imported: null };

  // Todo se valida con el dominio antes de escribir nada: un JSON dañado no se pasa a medias.
  const mirrors = mirrorsFile ? (readJson(mirrorsFile, 'mirrors') as unknown[]) : [];
  const records = recordsFile ? (readJson(recordsFile, 'records') as unknown[]) : [];
  const mirrorRows = mirrors.map((m, i) => {
    const snapshot = validate(mirrorsFile!, `espejo ${i + 1}`, () => Mirror.restore(m as never).toSnapshot());
    return [i + 1, snapshot.name, JSON.stringify(snapshot)] as const;
  });
  const recordRows = records.map((r, i) => {
    const snapshot = validate(recordsFile!, `rama ${i + 1}`, () => SyncRecord.restore(r as never).toSnapshot());
    return [snapshot.mirror, snapshot.branch, i + 1, JSON.stringify(snapshot)] as const;
  });

  const tmp = `${file}.importando`;
  for (const leftover of [tmp, `${tmp}-wal`, `${tmp}-shm`, `${tmp}-journal`]) rmSync(leftover, { force: true });
  const building = SqliteDatabase.open(tmp, { wal: false });
  try {
    building.transaction(() => {
      // Si un JSON tenía la misma entrada dos veces, vale la última (como al leerlo).
      for (const row of mirrorRows) {
        building.run('DELETE FROM mirrors WHERE name = ?', row[1]);
        building.run('INSERT INTO mirrors (seq, name, snapshot) VALUES (?, ?, ?)', ...row);
      }
      for (const row of recordRows) {
        building.run('DELETE FROM sync_records WHERE mirror = ? AND branch = ?', row[0], row[1]);
        building.run('INSERT INTO sync_records (mirror, branch, seq, snapshot) VALUES (?, ?, ?, ?)', ...row);
      }
    });
  } finally {
    building.close();
  }
  for (const json of [mirrorsFile, recordsFile]) {
    if (json && !json.endsWith(MIGRATED_SUFFIX)) renameSync(json, json + MIGRATED_SUFFIX);
  }
  renameSync(tmp, file);
  return { db: SqliteDatabase.open(file), imported: { mirrors: mirrorRows.length, records: recordRows.length } };
}

function readJson(file: string, key: string): unknown[] {
  let data: unknown;
  try {
    data = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    throw new Error(`no se pueden pasar los datos a SQLite: ${path.basename(file)} no es JSON válido.`);
  }
  const list = (data as Record<string, unknown> | null)?.[key];
  if (!Array.isArray(list)) throw new Error(`no se pueden pasar los datos a SQLite: ${path.basename(file)} no tiene la lista "${key}".`);
  return list;
}

function validate<T>(file: string, entry: string, work: () => T): T {
  try {
    return work();
  } catch (error) {
    throw new Error(`no se pueden pasar los datos a SQLite: ${path.basename(file)}, ${entry}: ${(error as Error).message}`);
  }
}
