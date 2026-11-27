import type { SyncRecord } from '../../../domain/sync-record.ts';
import type { BranchName, MirrorName } from '../../../domain/values.ts';

// Dónde se guarda el estado de sincronización de cada rama.
export interface SyncRecordStore {
  get(mirror: MirrorName, branch: BranchName): Promise<SyncRecord | null>;
  listFor(mirror: MirrorName): Promise<SyncRecord[]>;
  save(record: SyncRecord): Promise<void>;
  // Borra el estado de una rama (si no lo tiene, no hace nada).
  remove(mirror: MirrorName, branch: BranchName): Promise<void>;
  // Borra el estado de todas las ramas de un espejo.
  removeFor(mirror: MirrorName): Promise<void>;
}
