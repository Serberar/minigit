import { randomBytes } from 'node:crypto';
import { closeSync, mkdirSync, openSync, readFileSync, rmSync, statSync, utimesSync, writeSync } from 'node:fs';
import { hostname } from 'node:os';
import path from 'node:path';

export interface DataLockOptions {
  // Sin latido durante este tiempo, el bloqueo se da por abandonado.
  readonly staleMs?: number;
  // Cada cuánto renueva su latido el dueño.
  readonly heartbeatMs?: number;
  // Cuánto espera al arrancar a que un bloqueo ajeno caduque antes de rendirse.
  readonly waitMs?: number;
  readonly pid?: number;
  readonly host?: string;
  // Se llama una vez si hay que esperar a otro dueño.
  readonly onWait?: (message: string) => void;
}

interface LockInfo {
  readonly pid: number | null;
  readonly host: string | null;
  readonly id: string | null;
}

// Solo un Minigit puede usar una carpeta de datos: dos procesos escribiendo los mismos archivos se pisarían
// y perderían cambios. El bloqueo es un archivo cuyo dueño renueva la fecha cada pocos segundos (latido).
// Se da por abandonado si no late, o si es de este mismo equipo y su proceso ya no existe o tiene nuestro
// PID (en un contenedor, el proceso nuevo suele tener el mismo PID que el que murió).
export async function acquireDataLock(dataDir: string, options: DataLockOptions = {}): Promise<{ release: () => void }> {
  const staleMs = options.staleMs ?? 30_000;
  const heartbeatMs = options.heartbeatMs ?? 10_000;
  const waitMs = options.waitMs ?? staleMs + 5_000;
  const pid = options.pid ?? process.pid;
  const host = options.host ?? hostname();
  const id = randomBytes(12).toString('hex');

  mkdirSync(dataDir, { recursive: true });
  const file = path.join(dataDir, 'minigit.lock');
  const deadline = Date.now() + waitMs;
  let warned = false;

  for (;;) {
    try {
      const fd = openSync(file, 'wx');
      writeSync(fd, `${JSON.stringify({ pid, host, id })}\n`);
      closeSync(fd);
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
    const owner = readLock(file);
    if (isStale(file, owner, { staleMs, pid, host })) {
      rmSync(file, { force: true });
      continue;
    }
    if (Date.now() >= deadline) {
      throw new Error(
        `ya hay otro Minigit${owner.pid ? ` (proceso ${owner.pid}${owner.host ? ` en ${owner.host}` : ''})` : ''} usando la carpeta de datos ${dataDir}. Si no es así, borra ${file}.`,
      );
    }
    if (!warned) {
      warned = true;
      options.onWait?.(
        `la carpeta de datos está bloqueada por otro Minigit${owner.pid ? ` (proceso ${owner.pid})` : ''}; esperando hasta ${Math.round(waitMs / 1000)} s por si se paró sin liberarla…`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, Math.min(500, waitMs)));
  }

  const heartbeat = setInterval(() => {
    try {
      const now = new Date();
      utimesSync(file, now, now);
    } catch {
      // Si el archivo desapareció, el siguiente arranque lo verá libre.
    }
  }, heartbeatMs);
  heartbeat.unref();

  return {
    release: () => {
      clearInterval(heartbeat);
      if (readLock(file).id === id) rmSync(file, { force: true });
    },
  };
}

function isStale(file: string, owner: LockInfo, me: { staleMs: number; pid: number; host: string }): boolean {
  let age: number;
  try {
    age = Date.now() - statSync(file).mtimeMs;
  } catch {
    return true;
  }
  if (age > me.staleMs) return true;
  if (owner.host === me.host && owner.pid !== null) return owner.pid === me.pid || !isAlive(owner.pid);
  return false;
}

function readLock(file: string): LockInfo {
  try {
    const text = readFileSync(file, 'utf8').trim();
    if (/^\d+$/.test(text)) return { pid: Number(text), host: null, id: null };
    const data = JSON.parse(text) as Partial<{ pid: unknown; host: unknown; id: unknown }>;
    return {
      pid: Number.isInteger(data.pid) && (data.pid as number) > 0 ? (data.pid as number) : null,
      host: typeof data.host === 'string' ? data.host : null,
      id: typeof data.id === 'string' ? data.id : null,
    };
  } catch {
    return { pid: null, host: null, id: null };
  }
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: existe, pero es de otro usuario.
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}
