import path from 'node:path';
import type { HiddenRepositories } from '../../../application/ports/out/hidden-repositories.ts';
import { JsonFile } from './json-file.ts';

interface HiddenData {
  remotes: string[];
}

// Los repositorios ocultos en <datos>/hidden.json.
export class JsonHiddenRepositories implements HiddenRepositories {
  readonly #file: JsonFile<HiddenData>;

  constructor(dataDir: string) {
    this.#file = new JsonFile(path.join(dataDir, 'hidden.json'), () => ({ remotes: [] }));
  }

  async list(): Promise<string[]> {
    const data = await this.#file.read();
    return Array.isArray(data.remotes) ? data.remotes.filter((r) => typeof r === 'string') : [];
  }

  async set(remotes: readonly string[], hidden: boolean): Promise<void> {
    await this.#file.update((data) => {
      const current = new Set(Array.isArray(data.remotes) ? data.remotes : []);
      for (const r of remotes) {
        if (hidden) current.add(r);
        else current.delete(r);
      }
      return { remotes: [...current].sort() };
    });
  }
}
