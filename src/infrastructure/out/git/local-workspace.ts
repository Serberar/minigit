import { execFile, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readdir, realpath, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { FolderPreview, LocalProject, LocalWorkspace, ScanProgress } from '../../../application/ports/out/local-workspace.ts';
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

  async pickFolder(title: string): Promise<string | null> {
    if (process.platform !== 'win32') throw new Error('Este sistema no tiene la ventana para elegir carpetas: escribe la ruta.');
    // El título va por una variable de entorno; la ruta vuelve en UTF-8 (con tildes y eñes).
    const script = [
      '[Console]::OutputEncoding = [Text.Encoding]::UTF8',
      'Add-Type -AssemblyName System.Windows.Forms',
      '$owner = New-Object System.Windows.Forms.Form -Property @{ TopMost = $true; ShowInTaskbar = $false }',
      '$d = New-Object System.Windows.Forms.FolderBrowserDialog',
      '$d.Description = $env:MG_TITLE',
      '$d.ShowNewFolderButton = $true',
      "if ($d.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::Out.Write($d.SelectedPath) }",
      '$owner.Dispose()',
    ].join('; ');
    return new Promise((resolve, reject) =>
      execFile(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-STA', '-Command', script],
        { encoding: 'utf8', env: { ...process.env, MG_TITLE: title }, timeout: 30 * 60 * 1000, windowsHide: true },
        (error, stdout) => {
          if (error) return reject(new Error('No se pudo abrir la ventana para elegir carpeta.'));
          const chosen = stdout.trim();
          resolve(chosen ? chosen : null);
        },
      ),
    );
  }

  async openFolder(dir: string): Promise<void> {
    const [cmd, args] = process.platform === 'win32' ? ['explorer.exe', [dir]] : process.platform === 'darwin' ? ['open', [dir]] : ['xdg-open', [dir]];
    await new Promise<void>((resolve, reject) => {
      const child = spawn(cmd, args, { detached: true, stdio: 'ignore', windowsHide: false });
      child.once('error', reject);
      child.once('spawn', () => {
        child.unref();
        resolve();
      });
    });
  }

  async previewFolder(dir: string): Promise<FolderPreview> {
    const info = await stat(dir).catch(() => null);
    const empty: FolderPreview = { exists: false, isRepo: false, insideRepo: null, files: 0, sample: [], warnings: [], branch: null, remotes: [] };
    if (!info?.isDirectory()) return empty;
    const top = await runGit(['-C', dir, 'rev-parse', '--show-toplevel']);
    const same = (a: string, b: string) => path.resolve(a).replace(/[\\/]+$/, '').toLowerCase() === path.resolve(b).replace(/[\\/]+$/, '').toLowerCase();
    if (top.code === 0) {
      const root = top.stdout.trim();
      if (!same(await realpath(root).catch(() => root), await realpath(dir).catch(() => dir))) return { ...empty, exists: true, insideRepo: path.resolve(root) };
      const project = await this.inspect(dir);
      const changes = await this.#changedFiles(dir).catch(() => []);
      return { ...empty, exists: true, isRepo: true, files: changes.length, sample: changes.slice(0, 8), branch: project?.branch ?? null, remotes: project?.remotes ?? [] };
    }
    // Sin git: lo que se guardaría, preguntándoselo a git con un repositorio temporal (la carpeta no se toca).
    const tmp = await mkdtemp(path.join(os.tmpdir(), 'minigit-vista-'));
    try {
      await runGit(['init', '-q', '--bare', tmp]);
      const listed = await runGit(['--git-dir', tmp, '--work-tree', dir, 'ls-files', '--others', '--exclude-standard', '-z'], { timeoutMs: 120_000 });
      const files = listed.stdout.split('\0').filter(Boolean);
      const warnings: string[] = [];
      const modules = files.filter((f) => /(^|\/)node_modules\//.test(f)).length;
      if (modules) warnings.push(`Se guardaría la carpeta node_modules (${modules} archivos). Añade un archivo .gitignore con la línea node_modules.`);
      const secrets = files.filter((f) => /(^|\/)(\.env(\..*)?|id_rsa|id_ed25519|.*\.pem|.*\.key|credentials\.json)$/i.test(f));
      if (secrets.length) warnings.push(`Hay archivos que suelen llevar contraseñas o claves: ${secrets.slice(0, 5).join(', ')}. Si no quieres subirlos, añádelos a .gitignore.`);
      return { ...empty, exists: true, files: files.length, sample: files.slice(0, 8), warnings };
    } finally {
      await rm(tmp, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  async initWithCommit(dir: string, message: string): Promise<void> {
    await this.#git(dir, ['init', '-q', '-b', 'main']);
    // En Windows un antivirus puede tener un momento bloqueado el índice de git de una carpeta recién creada:
    // se reintenta unas veces antes de darlo por fallido.
    for (let attempt = 1; ; attempt++) {
      const add = await runGit(['-C', dir, 'add', '-A'], { timeoutMs: 120_000 });
      if (add.code === 0) break;
      if (attempt >= 4 || !/index\.lock|Permission denied|unable to (create|write|unlink)/i.test(add.stderr)) throw new Error(add.stderr.trim() || 'git add falló.');
      await new Promise((r) => setTimeout(r, 400 * attempt));
    }
    const run = await runGit(['-C', dir, 'commit', '-q', '--allow-empty', '-m', message], { timeoutMs: 120_000 });
    if (run.code !== 0) {
      if (/tell me who you are|user\.email|user\.name/i.test(run.stderr)) throw new Error('Falta tu nombre y correo de git: ponlos en Ajustes → Tu firma en los commits.');
      throw new Error(run.stderr.trim().split(/\r?\n/).slice(-3).join(' ') || 'git commit falló.');
    }
  }

  async pushAll(dir: string, remote: string): Promise<void> {
    for (const args of [['push', '-u', remote, '--all'], ['push', remote, '--tags']]) {
      const run = await runGit(['-C', dir, ...args], { timeoutMs: 600_000 });
      if (run.code !== 0) {
        // Lo rechazó Minigit (su hook): se dice su motivo, que viene en las líneas "remote:".
        if (/hook declined/i.test(run.stderr)) {
          const said = run.stderr.split(/\r?\n/).filter((l) => l.startsWith('remote:')).map((l) => l.replace(/^remote:\s*/, '').trim()).filter(Boolean);
          throw new Error(`Minigit no aceptó la subida${said.length ? `: ${said.join(' ')}` : '.'}`);
        }
        if (/non-fast-forward|fetch first/i.test(run.stderr)) {
          throw new Error('Esta carpeta tiene una historia distinta de la del proyecto en Minigit. Usa "Bajar a mi ordenador" en una carpeta nueva y copia ahí tus archivos.');
        }
        throw new Error(run.stderr.trim().split(/\r?\n/).slice(-3).join(' ') || 'git push falló.');
      }
    }
  }


  // Archivos con cambios sin guardar (también los nuevos). Con -z, tras un renombrado va su nombre anterior.
  async #changedFiles(dir: string): Promise<string[]> {
    const parts = (await this.#git(dir, ['status', '--porcelain=v1', '-z', '--untracked-files=all'])).split('\0');
    const files: string[] = [];
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i]!;
      if (!part) continue;
      if (part[0] === 'R' || part[0] === 'C') i++;
      files.push(part.slice(3));
    }
    return files;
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
