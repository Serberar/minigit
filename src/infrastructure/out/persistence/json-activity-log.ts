import path from 'node:path';
import type { ActivityEntry, ActivityLog } from '../../../application/ports/out/activity-log.ts';
import { JsonFile } from './json-file.ts';

interface Stored extends Omit<ActivityEntry, 'at'> {
  readonly at: string;
}

// Con almacenamiento JSON se guardan menos entradas: el archivo entero se reescribe en cada una.
export const JSON_ACTIVITY_KEEP = 2000;

export class JsonActivityLog implements ActivityLog {
  readonly #file: JsonFile<{ entries: Stored[] }>;

  constructor(dataDir: string) {
    this.#file = new JsonFile(path.join(dataDir, 'activity.json'), () => ({ entries: [] }));
  }

  record(entry: ActivityEntry): Promise<void> {
    return this.#file.update((data) => ({ entries: [...data.entries, { ...entry, at: entry.at.toISOString() }].slice(-JSON_ACTIVITY_KEEP) }));
  }

  async list(options: { mirror?: string | undefined; before?: Date | undefined; limit: number }): Promise<ActivityEntry[]> {
    const before = options.before?.toISOString();
    return (await this.#file.read()).entries
      .filter((e) => (options.mirror === undefined || e.mirror === options.mirror) && (before === undefined || e.at < before))
      .sort((a, b) => b.at.localeCompare(a.at))
      .slice(0, options.limit)
      .map((e) => ({ ...e, at: new Date(e.at) }));
  }
}
