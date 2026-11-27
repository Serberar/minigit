import type { Mirror } from '../../../domain/mirror.ts';
import type { MirrorName } from '../../../domain/values.ts';

// Dónde se guardan los espejos registrados.
export interface MirrorCatalog {
  get(name: MirrorName): Promise<Mirror | null>;
  list(): Promise<Mirror[]>;
  save(mirror: Mirror): Promise<void>;
  remove(name: MirrorName): Promise<void>;
}
