import type { ActivityEntry, ActivityLog } from '../../../application/ports/out/activity-log.ts';
import type { SqliteDatabase } from './database.ts';

// Cuántas entradas se guardan como mucho: las más antiguas se descartan.
export const ACTIVITY_KEEP = 20_000;

// Registro de actividad en SQLite. La fecha va como texto ISO (se ordena bien) y lo demás en JSON.
export class SqliteActivityLog implements ActivityLog {
  readonly #db: SqliteDatabase;

  constructor(db: SqliteDatabase) {
    this.#db = db;
  }

  async record(entry: ActivityEntry): Promise<void> {
    const { at, mirror, ...data } = entry;
    this.#db.transaction(() => {
      this.#db.run('INSERT INTO activity (at, mirror, data) VALUES (?, ?, ?)', at.toISOString(), mirror, JSON.stringify(data));
      this.#db.run('DELETE FROM activity WHERE id <= (SELECT max(id) FROM activity) - ?', ACTIVITY_KEEP);
    });
  }

  async list(options: { mirror?: string | undefined; before?: Date | undefined; limit: number }): Promise<ActivityEntry[]> {
    const where: string[] = [];
    const params: (string | number)[] = [];
    if (options.mirror !== undefined) {
      where.push('mirror = ?');
      params.push(options.mirror);
    }
    if (options.before !== undefined) {
      where.push('at < ?');
      params.push(options.before.toISOString());
    }
    const rows = this.#db.all<{ at: string; mirror: string | null; data: string }>(
      `SELECT at, mirror, data FROM activity ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY at DESC, id DESC LIMIT ?`,
      ...params,
      options.limit,
    );
    return rows.flatMap((r) => {
      try {
        const d = JSON.parse(r.data) as Omit<ActivityEntry, 'at' | 'mirror'>;
        return [{ ...d, at: new Date(r.at), mirror: r.mirror }];
      } catch {
        return [];
      }
    });
  }
}
