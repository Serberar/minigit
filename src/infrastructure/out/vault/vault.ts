import { execFile } from 'node:child_process';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

// Dónde se guarda la clave que cifra las credenciales. Cada sistema tiene su almacén; si no hay ninguno que
// funcione, un archivo legible solo por el usuario.
export type Protection = 'dpapi' | 'keychain' | 'secret-service' | 'file';

export interface KeyStore {
  readonly protection: Protection;
  // null si todavía no hay clave.
  load(): Promise<Buffer | null>;
  save(key: Buffer): Promise<void>;
}

const VAULT_FILE = 'credentials.enc';

interface VaultFile {
  readonly v: 1;
  readonly protection: Protection;
  readonly iv: string;
  readonly tag: string;
  readonly data: string;
}

// Credenciales de las plataformas (pares nombre-valor) cifradas con AES-256-GCM en la carpeta de datos. La clave
// la guarda el almacén del sistema. Si el archivo está dañado o falta la clave, se dice con un error claro y no
// se pierde nada: se pueden volver a escribir (reset).
export class CredentialVault {
  readonly #dir: string;
  readonly #stores: readonly KeyStore[];

  // `stores`, en orden de preferencia: se usa el primero que funcione. El último debería ser el de archivo.
  constructor(dir: string, stores: readonly KeyStore[]) {
    if (stores.length === 0) throw new Error('Hace falta al menos un almacén de claves.');
    this.#dir = dir;
    this.#stores = stores;
  }

  // Cómo están protegidas ahora (null si aún no hay nada guardado).
  async protection(): Promise<Protection | null> {
    return (await this.#file())?.protection ?? null;
  }

  async read(): Promise<Record<string, string>> {
    const file = await this.#file();
    if (!file) return {};
    const store = this.#stores.find((s) => s.protection === file.protection);
    if (!store) throw new Error(`Las credenciales se guardaron con un almacén (${file.protection}) que aquí no está disponible: vuelve a introducirlas.`);
    let key: Buffer | null;
    try {
      key = await store.load();
    } catch (error) {
      throw new Error(`No se pudo leer la clave de las credenciales (${file.protection}): ${error instanceof Error ? error.message : String(error)}`);
    }
    if (!key || key.length !== 32) throw new Error('Falta la clave para descifrar las credenciales guardadas: vuelve a introducirlas.');
    try {
      const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(file.iv, 'base64'));
      decipher.setAuthTag(Buffer.from(file.tag, 'base64'));
      const plain = Buffer.concat([decipher.update(Buffer.from(file.data, 'base64')), decipher.final()]).toString('utf8');
      const values = JSON.parse(plain) as unknown;
      if (!values || typeof values !== 'object' || Array.isArray(values)) throw new Error('formato');
      return Object.fromEntries(Object.entries(values).filter((e): e is [string, string] => typeof e[1] === 'string'));
    } catch {
      throw new Error('No se pudieron descifrar las credenciales guardadas (archivo dañado o clave distinta): vuelve a introducirlas.');
    }
  }

  async write(values: Readonly<Record<string, string>>): Promise<void> {
    await mkdir(this.#dir, { recursive: true });
    const current = await this.#file().catch(() => null);
    // Se sigue con el almacén que ya tenía clave, si aún la tiene; si no, el primero que funcione.
    let store: KeyStore | undefined;
    let key: Buffer | null = null;
    if (current) {
      store = this.#stores.find((s) => s.protection === current.protection);
      key = store ? await store.load().catch(() => null) : null;
      if (!key || key.length !== 32) store = undefined;
    }
    if (!store || !key) ({ store, key } = await this.#newKey());
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    const data = Buffer.concat([cipher.update(JSON.stringify(values), 'utf8'), cipher.final()]);
    const file: VaultFile = { v: 1, protection: store.protection, iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: data.toString('base64') };
    const target = path.join(this.#dir, VAULT_FILE);
    const tmp = `${target}.${process.pid}.tmp`;
    await writeFile(tmp, JSON.stringify(file), { mode: 0o600 });
    // En Windows un antivirus puede tener el archivo abierto un instante: se reintenta.
    for (let attempt = 1; ; attempt++) {
      try {
        await rename(tmp, target);
        break;
      } catch (error) {
        if (attempt >= 5 || !['EPERM', 'EBUSY', 'EACCES'].includes((error as NodeJS.ErrnoException).code ?? '')) {
          await rm(tmp, { force: true });
          throw error;
        }
        await new Promise((r) => setTimeout(r, 100 * attempt));
      }
    }
    await chmod(target, 0o600).catch(() => undefined);
  }

  // Borra lo guardado (las credenciales se pierden; la clave se queda en su almacén).
  async reset(): Promise<void> {
    await rm(path.join(this.#dir, VAULT_FILE), { force: true });
  }

  async #newKey(): Promise<{ store: KeyStore; key: Buffer }> {
    const problems: string[] = [];
    for (const store of this.#stores) {
      try {
        let key = await store.load();
        if (!key || key.length !== 32) {
          key = randomBytes(32);
          await store.save(key);
          // Solo vale si se puede volver a leer igual.
          const back = await store.load();
          if (!back || !back.equals(key)) throw new Error('la clave guardada no se lee igual');
        }
        return { store, key };
      } catch (error) {
        problems.push(`${store.protection}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    throw new Error(`No se pudo guardar la clave de las credenciales en ningún almacén (${problems.join('; ')}).`);
  }

  async #file(): Promise<VaultFile | null> {
    let text: string;
    try {
      text = await readFile(path.join(this.#dir, VAULT_FILE), 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
    let file: Partial<VaultFile>;
    try {
      file = JSON.parse(text) as Partial<VaultFile>;
    } catch {
      throw new Error('El archivo de credenciales está dañado: vuelve a introducirlas.');
    }
    if (!file || file.v !== 1 || typeof file.iv !== 'string' || typeof file.tag !== 'string' || typeof file.data !== 'string' || typeof file.protection !== 'string') {
      throw new Error('El archivo de credenciales está dañado: vuelve a introducirlas.');
    }
    return file as VaultFile;
  }
}

function run(cmd: string, args: readonly string[], input?: string): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = execFile(cmd, args, { timeout: 20_000, windowsHide: true, maxBuffer: 1024 * 1024 }, (error, stdout, stderr) => {
      if (error && (error as NodeJS.ErrnoException).code === 'ENOENT') return reject(new Error(`no está ${cmd}`));
      resolve({ code: error ? (typeof error.code === 'number' ? error.code : 1) : 0, stdout: String(stdout), stderr: String(stderr) });
    });
    child.stdin?.end(input ?? '');
  });
}

// Windows: la clave se cifra con DPAPI (ligada al usuario de Windows) y se guarda en un archivo.
export class DpapiKeyStore implements KeyStore {
  readonly protection = 'dpapi' as const;
  readonly #file: string;

  constructor(dir: string) {
    this.#file = path.join(dir, 'vault.key.dpapi');
  }

  async load(): Promise<Buffer | null> {
    let text: string;
    try {
      text = (await readFile(this.#file, 'utf8')).trim();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
    return Buffer.from(await this.#dpapi('Unprotect', text), 'base64');
  }

  async save(key: Buffer): Promise<void> {
    await mkdir(path.dirname(this.#file), { recursive: true });
    await writeFile(this.#file, await this.#dpapi('Protect', key.toString('base64')), { mode: 0o600 });
  }

  // El dato va por la entrada estándar, nunca en la línea de órdenes.
  async #dpapi(op: 'Protect' | 'Unprotect', base64: string): Promise<string> {
    const script = `$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.Security; $b=[Convert]::FromBase64String([Console]::In.ReadToEnd().Trim()); [Convert]::ToBase64String([System.Security.Cryptography.ProtectedData]::${op}($b,$null,[System.Security.Cryptography.DataProtectionScope]::CurrentUser))`;
    const r = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], base64);
    const out = r.stdout.trim();
    if (r.code !== 0 || !/^[A-Za-z0-9+/=]+$/.test(out)) throw new Error(`DPAPI falló: ${r.stderr.trim().split('\n')[0] ?? ''}`);
    return out;
  }
}

// macOS: la clave va en el Llavero del usuario.
export class KeychainKeyStore implements KeyStore {
  readonly protection = 'keychain' as const;

  async load(): Promise<Buffer | null> {
    const r = await run('security', ['find-generic-password', '-s', 'Minigit', '-a', 'vault-key', '-w']);
    if (r.code !== 0) return null;
    return Buffer.from(r.stdout.trim(), 'base64');
  }

  async save(key: Buffer): Promise<void> {
    const r = await run('security', ['add-generic-password', '-U', '-s', 'Minigit', '-a', 'vault-key', '-w', key.toString('base64')]);
    if (r.code !== 0) throw new Error(`el Llavero no la guardó: ${r.stderr.trim()}`);
  }
}

// Linux con escritorio: la clave va al Secret Service (GNOME Keyring, KWallet) con secret-tool.
export class SecretToolKeyStore implements KeyStore {
  readonly protection = 'secret-service' as const;

  async load(): Promise<Buffer | null> {
    const r = await run('secret-tool', ['lookup', 'service', 'minigit', 'account', 'vault-key']);
    const out = r.stdout.trim();
    return r.code === 0 && out ? Buffer.from(out, 'base64') : null;
  }

  async save(key: Buffer): Promise<void> {
    const r = await run('secret-tool', ['store', '--label=Minigit', 'service', 'minigit', 'account', 'vault-key'], key.toString('base64'));
    if (r.code !== 0) throw new Error(`secret-tool no la guardó: ${r.stderr.trim()}`);
  }
}

// Último recurso: la clave en un archivo que solo puede leer el usuario.
export class FileKeyStore implements KeyStore {
  readonly protection = 'file' as const;
  readonly #file: string;

  constructor(dir: string) {
    this.#file = path.join(dir, 'vault.key');
  }

  async load(): Promise<Buffer | null> {
    try {
      return Buffer.from((await readFile(this.#file, 'utf8')).trim(), 'base64');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
  }

  async save(key: Buffer): Promise<void> {
    await mkdir(path.dirname(this.#file), { recursive: true });
    await writeFile(this.#file, key.toString('base64'), { mode: 0o600 });
    await chmod(this.#file, 0o600).catch(() => undefined);
  }
}

// Los almacenes de este sistema, del mejor al de archivo.
export function systemKeyStores(dir: string, platform: NodeJS.Platform = process.platform): KeyStore[] {
  const best = platform === 'win32' ? [new DpapiKeyStore(dir)] : platform === 'darwin' ? [new KeychainKeyStore()] : [new SecretToolKeyStore()];
  return [...best, new FileKeyStore(dir)];
}
