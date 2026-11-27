import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

// Archivo JSON con escrituras en serie y atómicas (se escribe aparte y se renombra).
export class JsonFile<T> {
  readonly #file: string;
  readonly #empty: () => T;
  #queue: Promise<unknown> = Promise.resolve();

  constructor(file: string, empty: () => T) {
    this.#file = file;
    this.#empty = empty;
  }

  async read(): Promise<T> {
    let text: string;
    try {
      text = await readFile(this.#file, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return this.#empty();
      throw error;
    }
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new CorruptDataError(`${path.basename(this.#file)} no es JSON válido.`);
    }
  }

  get name(): string {
    return path.basename(this.#file);
  }

  update(change: (data: T) => T): Promise<void> {
    const job = this.#queue.then(async () => {
      const next = change(await this.read());
      await mkdir(path.dirname(this.#file), { recursive: true });
      const tmp = `${this.#file}.tmp`;
      try {
        await writeFile(tmp, JSON.stringify(next, null, 2), 'utf8');
        await renameWithRetry(tmp, this.#file);
      } catch (error) {
        await rm(tmp, { force: true }).catch(() => undefined);
        throw error;
      }
    });
    this.#queue = job.catch(() => undefined);
    return job;
  }
}

const TRANSIENT = new Set(['EPERM', 'EACCES', 'EBUSY']);

// En Windows, sustituir un archivo falla un instante (EPERM, EACCES, EBUSY) si alguien lo está leyendo
// o un antivirus lo tiene abierto. Se reintenta unas veces, esperando cada vez un poco más.
async function renameWithRetry(from: string, to: string, attempts = 10): Promise<void> {
  for (let i = 1; ; i++) {
    try {
      return await rename(from, to);
    } catch (error) {
      if (i >= attempts || !TRANSIENT.has((error as NodeJS.ErrnoException).code ?? '')) throw error;
      await new Promise((resolve) => setTimeout(resolve, 10 * i));
    }
  }
}

// Datos guardados que no se pueden leer. Es un fallo interno (no un error de la petición).
export class CorruptDataError extends Error {
  constructor(message: string) {
    super(`Datos dañados: ${message}`);
    this.name = 'CorruptDataError';
  }
}

// Reconstruye una entrada guardada; si no es válida, lo dice con el archivo y la entrada.
export function restoreEntry<T>(file: string, entry: string, restore: () => T): T {
  try {
    return restore();
  } catch (error) {
    throw new CorruptDataError(`${file}, ${entry}: ${error instanceof Error ? error.message : String(error)}`);
  }
}
