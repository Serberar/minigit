import { DatabaseSync } from 'node:sqlite';

// Base de datos SQLite de Minigit (<datos>/minigit.db): espejos y estado de sincronización de cada rama.
// Cada fila guarda la instantánea del dominio en JSON; el dominio sigue siendo quien la valida al leerla.
// Una sola conexión por proceso (el bloqueo de la carpeta de datos asegura un solo proceso).

// Versiones del esquema, en orden. Cada una se aplica una vez (PRAGMA user_version dice cuántas van).
const SCHEMA: readonly string[] = [
  `CREATE TABLE mirrors (
     seq INTEGER PRIMARY KEY,
     name TEXT NOT NULL UNIQUE,
     snapshot TEXT NOT NULL
   ) STRICT;
   CREATE TABLE sync_records (
     mirror TEXT NOT NULL,
     branch TEXT NOT NULL,
     seq INTEGER NOT NULL,
     snapshot TEXT NOT NULL,
     PRIMARY KEY (mirror, branch)
   ) STRICT;`,
  `CREATE TABLE activity (
     id INTEGER PRIMARY KEY,
     at TEXT NOT NULL,
     mirror TEXT,
     data TEXT NOT NULL
   ) STRICT;
   CREATE INDEX activity_mirror ON activity (mirror, id);`,
];

export class SqliteDatabase {
  readonly #db: DatabaseSync;

  private constructor(db: DatabaseSync) {
    this.#db = db;
  }

  // `wal`: diario WAL (lectores y escritor a la vez, como necesita la copia de seguridad en caliente).
  static open(file: string, options: { wal?: boolean } = {}): SqliteDatabase {
    const db = new DatabaseSync(file);
    try {
      db.exec('PRAGMA busy_timeout = 5000');
      db.exec(`PRAGMA journal_mode = ${options.wal === false ? 'DELETE' : 'WAL'}`);
      // Cada cambio llega al disco antes de responder: un corte de luz no pierde un estado ya confirmado.
      db.exec('PRAGMA synchronous = FULL');
      const database = new SqliteDatabase(db);
      database.#migrate();
      return database;
    } catch (error) {
      db.close();
      throw error;
    }
  }

  get version(): number {
    return Number((this.#db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version);
  }

  #migrate(): void {
    const current = this.version;
    if (current > SCHEMA.length) {
      throw new Error(`minigit.db es de una versión más nueva de Minigit (esquema ${current}); actualiza Minigit.`);
    }
    for (let v = current; v < SCHEMA.length; v++) {
      this.transaction(() => {
        this.#db.exec(SCHEMA[v]!);
        this.#db.exec(`PRAGMA user_version = ${v + 1}`);
      });
    }
  }

  // Todo o nada. Las llamadas no se anidan: cada operación de un almacén es una transacción.
  transaction<T>(work: () => T): T {
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      this.#db.exec('COMMIT');
      return result;
    } catch (error) {
      this.#db.exec('ROLLBACK');
      throw error;
    }
  }

  all<T>(sql: string, ...params: (string | number | null)[]): T[] {
    return this.#db.prepare(sql).all(...params) as T[];
  }

  get<T>(sql: string, ...params: (string | number | null)[]): T | undefined {
    return this.#db.prepare(sql).get(...params) as T | undefined;
  }

  run(sql: string, ...params: (string | number | null)[]): void {
    this.#db.prepare(sql).run(...params);
  }

  get isOpen(): boolean {
    return this.#db.isOpen;
  }

  close(): void {
    if (this.#db.isOpen) this.#db.close();
  }
}

// Fila que no se puede leer. Es un fallo interno (no un error de la petición).
export class CorruptRowError extends Error {
  constructor(message: string) {
    super(`Datos dañados: ${message}`);
    this.name = 'CorruptRowError';
  }
}

export function restoreRow<T>(entry: string, snapshot: string, restore: (value: never) => T): T {
  try {
    return restore(JSON.parse(snapshot) as never);
  } catch (error) {
    throw new CorruptRowError(`minigit.db, ${entry}: ${error instanceof Error ? error.message : String(error)}`);
  }
}
