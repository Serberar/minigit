import { randomBytes } from 'node:crypto';
import { readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

// Comprobación de salud: Minigit solo está sano si puede escribir en su carpeta de datos (un disco lleno, de
// solo lectura o desmontado deja los push sin estado). Escribe, lee y borra un archivo pequeño.
// El resultado se guarda unos segundos: /healthz no exige token y no debe servir para cargar el disco.
export function diskHealth(dataDir: string, options: { ttlMs?: number; timeoutMs?: number } = {}): () => Promise<boolean> {
  const ttl = options.ttlMs ?? 5000;
  const timeout = options.timeoutMs ?? 5000;
  let last: { at: number; healthy: boolean } | null = null;
  let running: Promise<boolean> | null = null;

  const probe = async (): Promise<boolean> => {
    const file = path.join(dataDir, `.salud-${process.pid}`);
    const content = randomBytes(8).toString('hex');
    try {
      await writeFile(file, content);
      const ok = (await readFile(file, 'utf8')) === content;
      await rm(file, { force: true });
      return ok;
    } catch {
      return false;
    }
  };

  return () => {
    if (last && Date.now() - last.at < ttl) return Promise.resolve(last.healthy);
    running ??= Promise.race([probe(), new Promise<boolean>((resolve) => setTimeout(() => resolve(false), timeout).unref())]).then((healthy) => {
      last = { at: Date.now(), healthy };
      running = null;
      return healthy;
    });
    return running;
  };
}
