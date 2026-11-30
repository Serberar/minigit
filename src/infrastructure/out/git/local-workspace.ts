import { existsSync } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { LocalProject, LocalWorkspace, ScanProgress } from '../../../application/ports/out/local-workspace.ts';
import { runGit } from './run-git.ts';

// Carpetas que nunca tienen proyectos del usuario y harían la búsqueda eterna.
const SKIP = new Set(
  [
    'node_modules', 'appdata', '$recycle.bin', 'system volume information', 'windows', 'program files', 'program files (x86)',
    'programdata', 'recovery', 'perflogs', 'msocache', 'vendor', 'venv', '.venv', '__pycache__', 'site-packages',
    'bower_components', 'dist', 'build', 'target', 'obj', 'bin', 'library', 'proc', 'sys', 'dev', 'snap',
  ].map((s) => s.toLowerCase()),
);
const PARALLEL = 24;

// Busca repositorios git en el disco: varias carpetas a la vez, sin entrar en las
// ocultas ni en las de la lista, y sin seguir buscando dentro de un repositorio ya encontrado.
export class GitLocalWorkspace implements LocalWorkspace {
  defaultRoots(): readonly string[] {
    if (process.platform !== 'win32') return [os.homedir()];
    const roots: string[] = [];
    for (let c = 67; c <= 90; c++) {
      const root = `${String.fromCharCode(c)}:\\`;
      if (existsSync(root)) roots.push(root);
    }
    return roots;
  }

  async scan(roots: readonly string[], maxDepth: number, onProgress?: (p: ScanProgress) => void): Promise<string[]> {
    const found: string[] = [];
    const queue = roots.map((dir) => ({ dir, depth: 0 }));
    let scanned = 0;
    let lastReport = 0;
    const visit = async ({ dir, depth }: { dir: string; depth: number }): Promise<void> => {
      let entries;
      try {
        entries = await readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }
      scanned++;
      if (entries.some((e) => e.name === '.git')) {
        found.push(dir);
        return;
      }
      if (depth >= maxDepth) return;
      for (const e of entries) {
        if (e.isDirectory() && !e.isSymbolicLink() && !e.name.startsWith('.') && !SKIP.has(e.name.toLowerCase())) {
          queue.push({ dir: path.join(dir, e.name), depth: depth + 1 });
        }
      }
      if (onProgress && Date.now() - lastReport > 250) {
        lastReport = Date.now();
        onProgress({ scanned, found: found.length, current: dir });
      }
    };
    let active = 0;
    await new Promise<void>((resolve) => {
      const pump = (): void => {
        while (active < PARALLEL && queue.length) {
          active++;
          void visit(queue.shift()!).finally(() => {
            active--;
            pump();
          });
        }
        if (!active && !queue.length) resolve();
      };
      pump();
    });
    onProgress?.({ scanned, found: found.length, current: '' });
    return found.sort((a, b) => a.localeCompare(b));
  }

  homeDir(): string {
    return os.homedir();
  }

  async clone(url: string, parent: string, folder: string): Promise<string> {
    if (!path.isAbsolute(parent)) throw new Error('La carpeta de destino tiene que ser una ruta completa.');
    if (!(await stat(parent).catch(() => null))?.isDirectory()) throw new Error(`No existe la carpeta ${parent}.`);
    const dest = path.join(parent, folder);
    if (path.dirname(dest) !== path.resolve(parent)) throw new Error('Nombre de carpeta no válido.');
    if (await stat(dest).catch(() => null)) throw new Error(`Ya existe ${dest}.`);
    const run = await runGit(['clone', '--quiet', '--', url, dest], { timeoutMs: 30 * 60 * 1000 });
    if (run.code !== 0) throw new Error(run.stderr.trim().split(/\r?\n/).slice(-3).join(' ') || 'git clone falló.');
    return dest;
  }

  async setRemote(dir: string, name: string, url: string): Promise<void> {
    const exists = (await runGit(['-C', dir, 'remote', 'get-url', '--', name])).code === 0;
    const run = await runGit(['-C', dir, 'remote', exists ? 'set-url' : 'add', '--', name, url]);
    if (run.code !== 0) throw new Error(run.stderr.trim() || 'No se pudo cambiar el remoto.');
  }

  async renameRemote(dir: string, from: string, to: string): Promise<void> {
    const run = await runGit(['-C', dir, 'remote', 'rename', '--', from, to]);
    if (run.code !== 0) throw new Error(run.stderr.trim() || 'No se pudo renombrar el remoto.');
  }

  async inspect(dir: string): Promise<LocalProject | null> {
    const [remotes, branch, name, email] = await Promise.all([
      runGit(['-C', dir, 'config', '--get-regexp', '^remote\\..*\\.url$']),
      runGit(['-C', dir, 'symbolic-ref', '--quiet', '--short', 'HEAD']),
      runGit(['-C', dir, 'config', 'user.name']),
      runGit(['-C', dir, 'config', 'user.email']),
    ]);
    if (remotes.code > 1) return null;
    return {
      path: dir,
      name: path.basename(dir),
      remotes: remotes.stdout
        .split(/\r?\n/)
        .filter(Boolean)
        .map((line) => {
          const [key = '', ...url] = line.split(' ');
          return { name: key.replace(/^remote\./, '').replace(/\.url$/, ''), url: url.join(' ') };
        }),
      branch: branch.code === 0 ? branch.stdout.trim() : null,
      userName: name.stdout.trim(),
      userEmail: email.stdout.trim(),
    };
  }
}
