// Copia de seguridad completa de los datos de Minigit:
//   npm run backup -- <carpeta destino> [--sin-secretos]
// Crea <destino>/minigit-<fecha>/ con el estado (espejos y sincronización), los secretos (salvo con
// --sin-secretos) y cada repositorio como un `git bundle` con todas sus ramas y etiquetas, más sus archivos de
// Git LFS (que no van en el bundle) en <nombre>.lfs/.
// Se puede hacer con Minigit en marcha: los archivos de estado se escriben de forma atómica.
import { execFileSync } from 'node:child_process';
import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { loadConfig } from '../src/infrastructure/config/config.ts';

export const STATE_FILES = ['mirrors.json', 'sync-records.json', 'activity.json', 'minigit.db'];

export function backup(dataDir: string, destination: string, options: { secrets: boolean } = { secrets: true }): string {
  if (!existsSync(dataDir)) throw new Error(`no existe la carpeta de datos ${dataDir}`);
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..+/, '').replace('T', '-');
  const target = path.join(destination, `minigit-${stamp}`);
  if (existsSync(target)) throw new Error(`ya existe ${target}`);
  mkdirSync(path.join(target, 'repos'), { recursive: true });

  const state: string[] = [];
  for (const file of STATE_FILES) {
    if (!existsSync(path.join(dataDir, file))) continue;
    if (file === 'minigit.db') {
      // Copiar el archivo a mano daría una base incoherente con Minigit en marcha (lo último puede estar aún
      // en el diario WAL). VACUUM INTO hace una copia completa y coherente desde una conexión de solo lectura.
      const db = new DatabaseSync(path.join(dataDir, file), { readOnly: true });
      try {
        db.prepare('VACUUM INTO ?').run(path.join(target, file));
      } finally {
        db.close();
      }
    } else {
      copyFileSync(path.join(dataDir, file), path.join(target, file));
    }
    state.push(file);
  }
  if (options.secrets && existsSync(path.join(dataDir, 'secrets'))) {
    cpSync(path.join(dataDir, 'secrets'), path.join(target, 'secrets'), { recursive: true });
  }

  const repos: { name: string; empty: boolean; lfs?: boolean }[] = [];
  const reposDir = path.join(dataDir, 'repos');
  for (const entry of existsSync(reposDir) ? readdirSync(reposDir) : []) {
    if (!entry.endsWith('.git')) continue;
    const name = entry.slice(0, -'.git'.length);
    const refs = execFileSync('git', ['for-each-ref', '--format=%(refname)'], { cwd: path.join(reposDir, entry), encoding: 'utf8' }).trim();
    if (!refs) {
      repos.push({ name, empty: true });
      continue;
    }
    execFileSync('git', ['bundle', 'create', path.join(target, 'repos', `${name}.bundle`), '--all'], {
      cwd: path.join(reposDir, entry),
      stdio: 'ignore',
    });
    const lfs = path.join(reposDir, entry, 'lfs', 'objects');
    if (existsSync(lfs)) cpSync(lfs, path.join(target, 'repos', `${name}.lfs`), { recursive: true });
    repos.push({ name, empty: false, lfs: existsSync(lfs) });
  }

  writeFileSync(
    path.join(target, 'manifest.json'),
    JSON.stringify({ format: 1, createdAt: new Date().toISOString(), state, secrets: options.secrets, repos }, null, 2),
  );
  return target;
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const destination = args.find((a) => !a.startsWith('--'));
  if (!destination) {
    console.error('Uso: npm run backup -- <carpeta destino> [--sin-secretos]');
    process.exit(1);
  }
  try {
    const config = loadConfig(process.env, process.cwd());
    const target = backup(config.dataDir, path.resolve(destination), { secrets: !args.includes('--sin-secretos') });
    console.log(`Copia creada en ${target}`);
    if (!args.includes('--sin-secretos')) console.log('Incluye los tokens de Minigit: guárdala en un sitio seguro.');
  } catch (error) {
    console.error(`No se pudo hacer la copia: ${(error as Error).message}`);
    process.exit(1);
  }
}
