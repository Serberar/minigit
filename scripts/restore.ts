// Restaura una copia hecha con `npm run backup`:
//   npm run restore -- <carpeta de la copia>
// Solo sobre una carpeta de datos sin espejos y con Minigit parado. Al arrancar, Minigit vuelve a escribir
// la configuración y los hooks de cada repositorio con la dirección del servidor de ese momento.
import { execFileSync } from 'node:child_process';
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { loadConfig } from '../src/infrastructure/config/config.ts';
import { acquireDataLock } from '../src/infrastructure/config/data-lock.ts';
import { STATE_FILES } from './backup.ts';

interface Manifest {
  readonly format: number;
  readonly state: string[];
  readonly secrets: boolean;
  readonly repos: { name: string; empty: boolean; lfs?: boolean }[];
}

const SAFE_NAME = /^[a-z0-9][a-z0-9._-]{0,63}$/;

export async function restore(source: string, dataDir: string): Promise<{ repos: number }> {
  const manifestFile = path.join(source, 'manifest.json');
  if (!existsSync(manifestFile)) throw new Error(`${source} no es una copia de Minigit (falta manifest.json)`);
  const manifest = JSON.parse(readFileSync(manifestFile, 'utf8')) as Manifest;
  if (manifest.format !== 1) throw new Error(`formato de copia desconocido: ${manifest.format}`);
  if (STATE_FILES.some((f) => existsSync(path.join(dataDir, f)))) {
    throw new Error(`la carpeta de datos ${dataDir} ya tiene espejos: restaura sobre una vacía`);
  }

  // Con Minigit en marcha sobre esta carpeta, no se restaura.
  const lock = await acquireDataLock(dataDir, { waitMs: 0 });
  try {
    for (const file of manifest.state) {
      if (!STATE_FILES.includes(file)) throw new Error(`archivo de estado inesperado en la copia: ${file}`);
      copyFileSync(path.join(source, file), path.join(dataDir, file));
    }
    if (manifest.secrets && existsSync(path.join(source, 'secrets'))) {
      cpSync(path.join(source, 'secrets'), path.join(dataDir, 'secrets'), { recursive: true });
    }
    const reposDir = path.join(dataDir, 'repos');
    mkdirSync(reposDir, { recursive: true });
    for (const repo of manifest.repos) {
      if (!SAFE_NAME.test(repo.name)) throw new Error(`nombre de repositorio no válido en la copia: ${repo.name}`);
      const dir = path.join(reposDir, `${repo.name}.git`);
      if (repo.empty) {
        execFileSync('git', ['init', '-q', '--bare', dir], { stdio: 'ignore' });
        continue;
      }
      execFileSync('git', ['clone', '-q', '--mirror', path.join(source, 'repos', `${repo.name}.bundle`), dir], { stdio: 'ignore' });
      // La copia no debe quedar como remoto del repositorio restaurado.
      execFileSync('git', ['remote', 'remove', 'origin'], { cwd: dir, stdio: 'ignore' });
      const lfs = path.join(source, 'repos', `${repo.name}.lfs`);
      if (repo.lfs && existsSync(lfs)) cpSync(lfs, path.join(dir, 'lfs', 'objects'), { recursive: true });
    }
    return { repos: manifest.repos.length };
  } finally {
    lock.release();
  }
}

if (import.meta.main) {
  const source = process.argv[2];
  if (!source) {
    console.error('Uso: npm run restore -- <carpeta de la copia>');
    process.exit(1);
  }
  try {
    const config = loadConfig(process.env, process.cwd());
    const { repos } = await restore(path.resolve(source), config.dataDir);
    console.log(`Restaurados ${repos} repositorios en ${config.dataDir}. Arranca Minigit para que repare los hooks.`);
  } catch (error) {
    console.error(`No se pudo restaurar: ${(error as Error).message}`);
    process.exit(1);
  }
}
