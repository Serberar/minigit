import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import path from 'node:path';
import { promisify } from 'node:util';
import type { DeleteKeyStore } from '../../../application/ports/out/delete-key.ts';
import { JsonFile } from './json-file.ts';

interface DeleteKeyData {
  salt: string | null;
  hash: string | null;
}

const derive = promisify(scrypt) as (key: string, salt: Buffer, length: number) => Promise<Buffer>;
const LENGTH = 32;

// La huella (scrypt con sal) de la clave para borrar, en <datos>/delete-key.json.
export class JsonDeleteKey implements DeleteKeyStore {
  readonly #file: JsonFile<DeleteKeyData>;

  constructor(dataDir: string) {
    this.#file = new JsonFile(path.join(dataDir, 'delete-key.json'), () => ({ salt: null, hash: null }));
  }

  async isSet(): Promise<boolean> {
    const data = await this.#file.read();
    return Boolean(data.salt && data.hash);
  }

  async set(key: string): Promise<void> {
    const salt = randomBytes(16);
    const hash = await derive(key.normalize('NFC'), salt, LENGTH);
    await this.#file.update(() => ({ salt: salt.toString('base64'), hash: hash.toString('base64') }));
  }

  async verify(key: string): Promise<boolean> {
    const data = await this.#file.read();
    if (!data.salt || !data.hash) return false;
    const expected = Buffer.from(data.hash, 'base64');
    const actual = await derive(key.normalize('NFC'), Buffer.from(data.salt, 'base64'), LENGTH);
    return expected.length === actual.length && timingSafeEqual(expected, actual);
  }
}
