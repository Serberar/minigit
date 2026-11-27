import path from 'node:path';
import type { SyncRecordStore } from '../../../application/ports/out/sync-record-store.ts';
import { SyncRecord, type SyncRecordSnapshot } from '../../../domain/sync-record.ts';
import type { BranchName, MirrorName } from '../../../domain/values.ts';
import { JsonFile, restoreEntry } from './json-file.ts';

interface RecordsData {
  records: SyncRecordSnapshot[];
}

export class JsonSyncRecordStore implements SyncRecordStore {
  readonly #file: JsonFile<RecordsData>;

  constructor(dataDir: string) {
    this.#file = new JsonFile(path.join(dataDir, 'sync-records.json'), () => ({ records: [] }));
  }

  async get(mirror: MirrorName, branch: BranchName): Promise<SyncRecord | null> {
    const { records } = await this.#file.read();
    const found = records.find((r) => r.mirror === mirror && r.branch === branch);
    return found ? this.#restore(found) : null;
  }

  async listFor(mirror: MirrorName): Promise<SyncRecord[]> {
    const { records } = await this.#file.read();
    return records.filter((r) => r.mirror === mirror).map((r) => this.#restore(r));
  }

  #restore(snapshot: SyncRecordSnapshot): SyncRecord {
    const entry = `rama ${String(snapshot?.branch)} de ${String(snapshot?.mirror)}`;
    return restoreEntry(this.#file.name, entry, () => SyncRecord.restore(snapshot));
  }

  remove(mirror: MirrorName, branch: BranchName): Promise<void> {
    return this.#file.update((data) => ({ records: data.records.filter((r) => !(r.mirror === mirror && r.branch === branch)) }));
  }

  removeFor(mirror: MirrorName): Promise<void> {
    return this.#file.update((data) => ({ records: data.records.filter((r) => r.mirror !== mirror) }));
  }

  save(record: SyncRecord): Promise<void> {
    const snapshot = record.toSnapshot();
    return this.#file.update((data) => ({
      records: [
        ...data.records.filter((r) => !(r.mirror === snapshot.mirror && r.branch === snapshot.branch)),
        snapshot,
      ],
    }));
  }
}
