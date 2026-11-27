// El bloqueo de la carpeta de datos tras una caída en un contenedor.
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { hostname, tmpdir } from 'node:os';
import path from 'node:path';

const root = new URL('../../', import.meta.url).href;
const { acquireDataLock } = await import(root + 'src/infrastructure/config/data-lock.ts');
const tmp = await mkdtemp(path.join(tmpdir(), 'mg-r10-'));
const lockFile = path.join(tmp, 'minigit.lock');

const attempt = async (label: string) => {
  const t0 = Date.now();
  try {
    const lock = await acquireDataLock(tmp);
    console.log(`${label} -> arranca en ${((Date.now() - t0) / 1000).toFixed(1)} s`);
    lock.release();
  } catch (error) {
    console.log(`${label} -> NO arranca tras ${((Date.now() - t0) / 1000).toFixed(1)} s: ${(error as Error).message.slice(0, 60)}`);
  }
};

// 1) Reinicio en el mismo contenedor: el proceso nuevo tiene el mismo PID que el que murió.
await writeFile(lockFile, JSON.stringify({ pid: process.pid, host: hostname(), id: 'viejo' }));
await attempt('1) mismo equipo, mismo PID');

// 2) El PID del muerto lo reutiliza otro programa vivo del mismo equipo.
await writeFile(lockFile, JSON.stringify({ pid: process.ppid, host: hostname(), id: 'viejo' }));
await attempt('2) mismo equipo, PID reutilizado por otro programa');

// 3) Contenedor nuevo (otro nombre de equipo) tras la caída del anterior.
await writeFile(lockFile, JSON.stringify({ pid: 1, host: 'contenedor-anterior', id: 'viejo' }));
await attempt('3) otro equipo, bloqueo recién abandonado');

// 4) Bloqueo del formato anterior (solo el PID) que alguien dejó.
await writeFile(lockFile, `${process.pid}\n`);
await attempt('4) formato antiguo');
await rm(tmp, { recursive: true, force: true });
