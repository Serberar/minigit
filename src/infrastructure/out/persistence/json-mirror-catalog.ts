import path from 'node:path';
import type { MirrorCatalog } from '../../../application/ports/out/mirror-catalog.ts';
import { Mirror, type MirrorSnapshot } from '../../../domain/mirror.ts';
import type { MirrorName } from '../../../domain/values.ts';
import { JsonFile, restoreEntry } from './json-file.ts';

interface CatalogData {
  mirrors: MirrorSnapshot[];
}

export class JsonMirrorCatalog implements MirrorCatalog {
  readonly #file: JsonFile<CatalogData>;

  constructor(dataDir: string) {
    this.#file = new JsonFile(path.join(dataDir, 'mirrors.json'), () => ({ mirrors: [] }));
  }

  async get(name: MirrorName): Promise<Mirror | null> {
    const { mirrors } = await this.#file.read();
    const found = mirrors.find((m) => m.name === name);
    return found ? this.#restore(found) : null;
  }

  async list(): Promise<Mirror[]> {
    const { mirrors } = await this.#file.read();
    return mirrors.map((m) => this.#restore(m));
  }

  #restore(snapshot: MirrorSnapshot): Mirror {
    return restoreEntry(this.#file.name, `espejo ${String(snapshot?.name)}`, () => Mirror.restore(snapshot));
  }

  remove(name: MirrorName): Promise<void> {
    return this.#file.update((data) => ({ mirrors: data.mirrors.filter((m) => m.name !== name) }));
  }

  save(mirror: Mirror): Promise<void> {
    const snapshot = mirror.toSnapshot();
    return this.#file.update((data) => ({
      mirrors: [...data.mirrors.filter((m) => m.name !== snapshot.name), snapshot],
    }));
  }
}
