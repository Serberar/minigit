import { existsSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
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
