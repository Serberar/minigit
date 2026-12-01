import path from 'node:path';
import type { WorkFolderStore } from '../../../application/ports/out/work-folder.ts';
import { JsonFile } from './json-file.ts';

interface WorkFolderData {
  path: string | null;
}

// La carpeta de trabajo en <datos>/work-folder.json.
export class JsonWorkFolder implements WorkFolderStore {
  readonly #file: JsonFile<WorkFolderData>;

  constructor(dataDir: string) {
    this.#file = new JsonFile(path.join(dataDir, 'work-folder.json'), () => ({ path: null }));
  }

  async get(): Promise<string | null> {
    const data = await this.#file.read();
    return typeof data.path === 'string' && data.path ? data.path : null;
  }

  async set(folder: string | null): Promise<void> {
    await this.#file.update(() => ({ path: folder }));
  }
}
