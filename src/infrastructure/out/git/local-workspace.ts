import { existsSync } from 'node:fs';
import { appendFile, mkdir, readdir, readFile, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { FileChange, LocalProject, LocalWorkspace, ProjectStatus, ScanProgress } from '../../../application/ports/out/local-workspace.ts';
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

  async status(dir: string, fetch: boolean): Promise<ProjectStatus> {
    let offline = false;
    if (fetch) offline = (await runGit(['-C', dir, 'fetch', '--quiet', 'origin'], { timeoutMs: 30_000 })).code !== 0;
    const out = await this.#git(dir, ['status', '--porcelain=v1', '-b', '-z', '--untracked-files=all']);
    const parts = out.split('\0');
    const head = parts.shift() ?? '';
    const changes: FileChange[] = [];
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i]!;
      if (!part) continue;
      const code = part.slice(0, 2);
      // Con -z, el nombre anterior de un renombrado va a continuación.
      const from = code[0] === 'R' || code[0] === 'C' ? (parts[++i] ?? null) : null;
      changes.push({ code: code.trim(), file: part.slice(3), from });
    }
    const upstream = /\.\.\.(\S+)/.exec(head)?.[1] ?? null;
    const ahead = Number(/ahead (\d+)/.exec(head)?.[1] ?? 0);
    const behind = Number(/behind (\d+)/.exec(head)?.[1] ?? 0);
    const lines = (s: string) => s.split(/\r?\n/).filter(Boolean).slice(0, 50);
    const subjects = async (range: string) => lines(await this.#git(dir, ['log', '--format=%s', range]).catch(() => ''));
    return {
      // "## rama...origin/rama [ahead 1]", "## rama" o "## No commits yet on rama"; sin rama, "## HEAD (no branch)".
      branch: ((name) => (name && !name.startsWith('HEAD (') ? name : null))(head.replace(/^## (No commits yet on )?/, '').split('...')[0]!.replace(/ \[.*\]$/, '').trim()),
      upstream,
      ahead,
      behind,
      changes,
      incoming: behind ? await subjects('HEAD..@{u}') : [],
      outgoing: ahead ? await subjects('@{u}..HEAD') : [],
      offline,
    };
  }

  async discardFile(dir: string, file: string): Promise<void> {
    const change = (await this.status(dir, false)).changes.find((c) => c.file === file);
    if (!change) throw new Error(`${file} no tiene cambios.`);
    const removeNew = () => rm(path.join(dir, file), { force: true });
    if (change.code === '??') await this.#git(dir, ['clean', '-f', '--', file]);
    else if (change.code.startsWith('A')) {
      await this.#git(dir, ['rm', '-f', '--cached', '--', file]);
      await removeNew();
    } else if (change.code.startsWith('R') && change.from) {
      await this.#git(dir, ['rm', '-f', '--cached', '--', file]);
      await this.#git(dir, ['restore', '--source=HEAD', '--staged', '--worktree', '--', change.from]);
      await removeNew();
    } else await this.#git(dir, ['restore', '--source=HEAD', '--staged', '--worktree', '--', file]);
  }

  async discardAll(dir: string): Promise<void> {
    await this.#git(dir, ['reset', '--hard', 'HEAD']);
    await this.#git(dir, ['clean', '-fd']);
  }

  async ignoreLocally(dir: string, files: readonly string[]): Promise<void> {
    const known = new Set((await this.status(dir, false)).changes.map((c) => c.file));
    const unknown = files.filter((f) => !known.has(f));
    if (unknown.length) throw new Error(`Sin cambios: ${unknown.join(', ')}`);
    const exclude = path.join(dir, '.git', 'info', 'exclude');
    await mkdir(path.dirname(exclude), { recursive: true });
    const current = await readFile(exclude, 'utf8').catch(() => '');
    // Cada archivo, con sus caracteres especiales escapados para que el patrón sea solo ese archivo.
    const patterns = files.map((f) => `/${f.replace(/\\/g, '/').replace(/([*?[\]!#\\])/g, '\\$1')}`);
    await appendFile(exclude, `${current && !current.endsWith('\n') ? '\n' : ''}# Minigit: no subir nunca\n${patterns.join('\n')}\n`);
  }

  async pull(dir: string): Promise<void> {
    const run = await runGit(['-C', dir, 'pull', '--rebase', '--autostash'], { timeoutMs: 120_000 });
    if (run.code !== 0) {
      await runGit(['-C', dir, 'rebase', '--abort']);
      throw new Error('Tus cambios y los del remoto tocan las mismas líneas y no se pueden juntar solos. Ábrelo en tu editor para resolverlo.');
    }
  }

  async commitAndPush(dir: string, message: string): Promise<void> {
    if ((await this.status(dir, false)).changes.length) {
      await this.#git(dir, ['add', '-A']);
      await this.#git(dir, ['commit', '-q', '-m', message]);
    }
    const push = () => runGit(['-C', dir, 'push', '-u', 'origin', 'HEAD'], { timeoutMs: 120_000 });
    let run = await push();
    if (run.code !== 0 && /rejected|fetch first|non-fast-forward/i.test(run.stderr)) {
      await this.pull(dir);
      run = await push();
    }
    if (run.code !== 0) throw new Error(run.stderr.trim().split(/\r?\n/).slice(-4).join(' ') || 'git push falló.');
  }

  async #git(dir: string, args: readonly string[]): Promise<string> {
    const run = await runGit(['-C', dir, ...args], { timeoutMs: 60_000 });
    if (run.code !== 0) throw new Error((run.stderr || run.stdout).trim() || `git ${args[0]} falló.`);
    return run.stdout;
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
