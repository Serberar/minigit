import { randomBytes } from 'node:crypto';
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { MIN_TOKEN_LENGTH, type Config } from './config.ts';

export interface Secrets {
  // Token de acceso a la API y a la interfaz.
  readonly apiToken: string;
  // De dónde sale: variable de entorno o archivo generado en los datos.
  readonly apiTokenFile: string | null;
  // Token que solo sirve para que los hooks avisen de un push.
  readonly hookToken: string;
  // Archivo con la cabecera que envía el hook.
  readonly hookHeaderFile: string;
}

// Carga los secretos de la instalación. Lo que no venga de variables de entorno se genera
// una vez y se guarda en <datos>/secrets, legible solo por el usuario del servidor.
export async function loadSecrets(config: Config): Promise<Secrets> {
  const dir = path.join(config.dataDir, 'secrets');
  await mkdir(dir, { recursive: true, mode: 0o700 });

  const apiTokenFile = config.apiToken ? null : path.join(dir, 'api-token');
  const apiToken = config.apiToken ?? (await readOrCreate(path.join(dir, 'api-token')));
  const hookToken = await readOrCreate(path.join(dir, 'hook-token'));

  const hookHeaderFile = path.join(dir, 'hook-header');
  await writeFile(hookHeaderFile, `Authorization: Bearer ${hookToken}\n`, { mode: 0o600 });
  await chmod(hookHeaderFile, 0o600);

  return { apiToken, apiTokenFile, hookToken, hookHeaderFile };
}

async function readOrCreate(file: string): Promise<string> {
  try {
    const existing = (await readFile(file, 'utf8')).trim();
    if (existing.length >= MIN_TOKEN_LENGTH) return existing;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  const token = randomBytes(32).toString('base64url');
  await writeFile(file, `${token}\n`, { mode: 0o600 });
  await chmod(file, 0o600);
  return token;
}
