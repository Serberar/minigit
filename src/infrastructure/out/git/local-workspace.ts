import { execFile, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { appendFile, mkdir, mkdtemp, readdir, readFile, realpath, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { BranchList, FileChange, FileDiff, FolderPreview, LocalProject, LocalWorkspace, ProjectStatus, ScanProgress } from '../../../application/ports/out/local-workspace.ts';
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

  async clone(url: string, parent: string, folder: string, authHeader: string | null = null): Promise<string> {
    if (!path.isAbsolute(parent)) throw new Error('La carpeta de destino tiene que ser una ruta completa.');
    if (!(await stat(parent).catch(() => null))?.isDirectory()) throw new Error(`No existe la carpeta ${parent}.`);
    const dest = path.join(parent, folder);
    if (path.dirname(dest) !== path.resolve(parent)) throw new Error('Nombre de carpeta no válido.');
    if (await stat(dest).catch(() => null)) throw new Error(`Ya existe ${dest}.`);
    // La cabecera va por variables de entorno de git (no en la línea de órdenes ni en el .git/config del clon).
    const env: NodeJS.ProcessEnv | undefined =
      authHeader && /^https?:\/\//i.test(url)
        ? { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: `http.${new URL(url).origin}/.extraheader`, GIT_CONFIG_VALUE_0: `Authorization: ${authHeader}`, GIT_TERMINAL_PROMPT: '0' }
        : undefined;
    const run = await runGit(['clone', '--quiet', '--', url, dest], { timeoutMs: 30 * 60 * 1000, ...(env ? { env } : {}) });
    if (run.code !== 0) {
      const text = run.stderr.trim().split(/\r?\n/).slice(-3).join(' ') || 'git clone falló.';
      throw new Error(authHeader ? text.split(authHeader).join('***') : text);
    }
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
    const merging = (await runGit(['-C', dir, 'rev-parse', '--verify', '-q', 'MERGE_HEAD'])).code === 0;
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
      recent: await this.#recent(dir, upstream !== null),
      merging,
      conflicts: merging ? await this.#unresolved(dir, changes) : [],
      offline,
    };
  }

  // Los últimos 10 commits; los que no están en la rama remota, marcados (sin rama remota, ninguno está subido).
  async #recent(dir: string, tracked: boolean): Promise<{ sha: string; subject: string; author: string; date: string; pushed: boolean }[]> {
    const log = await runGit(['-C', dir, 'log', '-10', '--format=%H%x1f%s%x1f%an%x1f%cI', 'HEAD']);
    if (log.code !== 0) return [];
    const unpushed = new Set(tracked ? (await runGit(['-C', dir, 'rev-list', '@{u}..HEAD'])).stdout.split(/\r?\n/).filter(Boolean) : []);
    return log.stdout
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => {
        const [sha = '', subject = '', author = '', date = ''] = line.split('\x1f');
        return { sha, subject, author, date, pushed: tracked && !unpushed.has(sha) };
      });
  }

  async diffFile(dir: string, file: string): Promise<FileDiff> {
    const change = (await this.status(dir, false)).changes.find((c) => c.file === file);
    if (!change) throw new Error(`${file} no tiene cambios.`);
    const MAX_LINES = 3000;
    const hasHead = (await runGit(['-C', dir, 'rev-parse', '--verify', '-q', 'HEAD'])).code === 0;
    // Un archivo nuevo (o un proyecto sin commits): el archivo entero, como líneas añadidas.
    if (change.code === '??' || !hasHead) {
      const full = path.join(dir, file);
      const info = await stat(full).catch(() => null);
      if (!info?.isFile()) return { text: '', binary: false, truncated: false };
      const data = await readFile(full);
      if (data.subarray(0, 8000).includes(0)) return { text: '', binary: true, truncated: false };
      const lines = data.toString('utf8').split(/\r?\n/);
      const shown = lines.slice(0, MAX_LINES);
      return { text: `@@ archivo nuevo @@\n${shown.map((l) => `+${l}`).join('\n')}`, binary: false, truncated: lines.length > MAX_LINES };
    }
    const paths = change.from ? [change.from, file] : [file];
    const out = await this.#git(dir, ['diff', 'HEAD', '--no-color', '--no-ext-diff', '--find-renames', '--', ...paths]);
    if (/^Binary files /m.test(out)) return { text: '', binary: true, truncated: false };
    const lines = out.split(/\r?\n/);
    const start = lines.findIndex((l) => l.startsWith('@@'));
    const body = start >= 0 ? lines.slice(start) : [];
    return { text: body.slice(0, MAX_LINES).join('\n'), binary: false, truncated: body.length > MAX_LINES };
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

  // Archivos de una unión que todavía tienen las marcas de choque de git (aunque git ya no los vea como choque).
  async #unresolved(dir: string, changes: readonly FileChange[]): Promise<string[]> {
    const out: string[] = [];
    for (const c of changes) {
      if (c.code === 'D' || c.code === '??') continue;
      const text = await readFile(path.join(dir, c.file), 'utf8').catch(() => '');
      if (/^(<{7}|>{7})( |$)/m.test(text)) out.push(c.file);
    }
    return out;
  }

  async commitAndPush(dir: string, message: string): Promise<void> {
    const now = await this.status(dir, false);
    // Nunca se guardan las marcas de un choque sin resolver (acabarían en tus servicios).
    if (now.conflicts.length) throw new Error(`Aún quedan choques sin resolver en ${now.conflicts.join(', ')}: elige qué se queda en cada uno y vuelve a guardar.`);
    if (now.changes.length) {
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

  // Ramas del proyecto: las de este ordenador (con cuántos commits solo tiene cada una) y las que solo están en
  // el remoto. La principal es la que el remoto marca como tal (origin/HEAD), o main / master.
  async branches(dir: string): Promise<BranchList> {
    const current = (await runGit(['-C', dir, 'symbolic-ref', '--quiet', '--short', 'HEAD'])).stdout.trim() || null;
    const local = (await this.#git(dir, ['for-each-ref', 'refs/heads', '--format=%(refname:short)%1f%(upstream:short)']))
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => {
        const [name = '', upstream = ''] = line.split('\x1f');
        return { name, upstream: upstream || null };
      });
    const names = new Set(local.map((b) => b.name));
    const remote = (await this.#git(dir, ['for-each-ref', 'refs/remotes/origin', '--format=%(refname:short)']).catch(() => ''))
      .split(/\r?\n/)
      .map((r) => r.trim().replace(/^origin\//, ''))
      .filter((r) => r && r !== 'HEAD' && r !== 'origin' && !names.has(r));
    const originHead = (await runGit(['-C', dir, 'symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'])).stdout.trim().replace(/^origin\//, '');
    const main = originHead || (names.has('main') ? 'main' : names.has('master') ? 'master' : (current ?? 'main'));
    const unique = async (name: string): Promise<number> => {
      // Con --branches, --exclude va sin refs/heads/ delante.
      const r = await runGit(['-C', dir, 'rev-list', '--count', `refs/heads/${name}`, '--not', `--exclude=${name}`, '--branches', '--remotes']);
      return r.code === 0 ? Number(r.stdout.trim()) || 0 : 0;
    };
    return {
      current,
      main,
      branches: [
        ...(await Promise.all(local.map(async (b) => ({ name: b.name, current: b.name === current, upstream: b.upstream, remoteOnly: false, unique: await unique(b.name) })))),
        ...remote.map((name) => ({ name, current: false, upstream: `origin/${name}`, remoteOnly: true, unique: 0 })),
      ],
    };
  }

  // Cambia de rama. Con cambios sin guardar, solo si se pide llevarlos (y git no deja que se pierdan: si chocan
  // con la otra rama, no cambia). Una rama que solo está en el remoto se baja y queda siguiéndola.
  async switchBranch(dir: string, branch: string, carry: boolean): Promise<void> {
    if (!carry && (await this.status(dir, false)).changes.length) throw new Error('Tienes cambios sin guardar: guárdalos antes, o llévatelos a la otra rama.');
    const exists = (await runGit(['-C', dir, 'rev-parse', '--verify', '-q', `refs/heads/${branch}`])).code === 0;
    const args = exists ? ['switch', '--', branch] : ['switch', '--track', `origin/${branch}`];
    const run = await runGit(['-C', dir, ...args]);
    if (run.code !== 0) {
      if (/would be overwritten|overwritten by checkout/i.test(run.stderr)) throw new Error('Tus cambios sin guardar chocan con los de esa rama: guárdalos antes de cambiar.');
      throw new Error(run.stderr.trim().split(/\r?\n/).slice(-2).join(' ') || 'No se pudo cambiar de rama.');
    }
  }

  // Crea una rama desde otra (o desde la actual) y se cambia a ella; los cambios sin guardar vienen con ella.
  async createBranch(dir: string, name: string, from: string | null): Promise<void> {
    if ((await runGit(['-C', dir, 'check-ref-format', '--branch', name])).code !== 0) throw new Error(`"${name}" no vale como nombre de rama.`);
    if ((await runGit(['-C', dir, 'rev-parse', '--verify', '-q', `refs/heads/${name}`])).code === 0) throw new Error(`Ya hay una rama ${name}.`);
    const run = await runGit(['-C', dir, 'switch', '-c', name, ...(from ? [from] : [])]);
    if (run.code !== 0) throw new Error(run.stderr.trim().split(/\r?\n/).slice(-2).join(' ') || 'No se pudo crear la rama.');
  }

  // Qué se añadiría a `into` al juntar `branch` (trae antes lo último del remoto, si puede).
  async mergePreview(dir: string, branch: string, into: string): Promise<{ commits: string[]; offline: boolean }> {
    const offline = (await runGit(['-C', dir, 'fetch', '--quiet', 'origin'], { timeoutMs: 30_000 })).code !== 0;
    const base = (await runGit(['-C', dir, 'rev-parse', '--verify', '-q', `refs/remotes/origin/${into}`])).code === 0 ? `origin/${into}` : into;
    const log = await runGit(['-C', dir, 'log', '--format=%s', '-50', `${base}..${branch}`]);
    return { commits: log.stdout.split(/\r?\n/).filter(Boolean), offline };
  }

  // Junta `branch` en `into`: pasa a `into`, la pone al día con el remoto y junta. Si chocan, o lo deja como
  // estaba (y dice qué archivos chocan), o deja los choques para resolverlos en el editor (keepConflicts).
  async merge(dir: string, branch: string, into: string, keepConflicts: boolean): Promise<{ conflicts: string[] }> {
    if ((await this.status(dir, false)).changes.length) throw new Error('Tienes cambios sin guardar: guárdalos antes de juntar.');
    const back = (await runGit(['-C', dir, 'symbolic-ref', '--quiet', '--short', 'HEAD'])).stdout.trim();
    await this.switchBranch(dir, into, false);
    await runGit(['-C', dir, 'fetch', '--quiet', 'origin'], { timeoutMs: 30_000 });
    if ((await runGit(['-C', dir, 'rev-parse', '--verify', '-q', '@{u}'])).code === 0) {
      const ff = await runGit(['-C', dir, 'merge', '--ff-only', '--quiet', '@{u}']);
      if (ff.code !== 0) {
        if (back) await runGit(['-C', dir, 'switch', '--', back]);
        throw new Error(`${into} tiene commits propios que no están en el remoto y el remoto tiene otros: sube o trae ${into} antes de juntar.`);
      }
    }
    const run = await runGit(['-C', dir, 'merge', '--no-edit', '--no-ff', '--', branch], { timeoutMs: 120_000 });
    if (run.code === 0) return { conflicts: [] };
    const conflicts = (await runGit(['-C', dir, 'diff', '--name-only', '--diff-filter=U'])).stdout.split(/\r?\n/).filter(Boolean);
    if (!conflicts.length) {
      await runGit(['-C', dir, 'merge', '--abort']);
      if (back) await runGit(['-C', dir, 'switch', '--', back]);
      throw new Error(run.stderr.trim().split(/\r?\n/).slice(-2).join(' ') || 'No se pudo juntar.');
    }
    if (!keepConflicts) {
      await runGit(['-C', dir, 'merge', '--abort']);
      if (back) await runGit(['-C', dir, 'switch', '--', back]);
    }
    return { conflicts };
  }

  // Deja una unión a medias como estaba antes de empezarla.
  async abortMerge(dir: string): Promise<void> {
    await this.#git(dir, ['merge', '--abort']);
  }

  // Borra una rama de este ordenador. Si tiene commits que no están en ninguna otra, solo con force.
  async deleteBranch(dir: string, name: string, force: boolean): Promise<void> {
    const current = (await runGit(['-C', dir, 'symbolic-ref', '--quiet', '--short', 'HEAD'])).stdout.trim();
    if (current === name) throw new Error('No se puede borrar la rama en la que estás: cambia antes a otra.');
    const run = await runGit(['-C', dir, 'branch', force ? '-D' : '-d', '--', name]);
    if (run.code !== 0) {
      if (/not fully merged/i.test(run.stderr)) throw new Error(`${name} tiene commits que no están en ninguna otra rama.`);
      throw new Error(run.stderr.trim().split(/\r?\n/).slice(-2).join(' ') || 'No se pudo borrar la rama.');
    }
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
      const changes = (await this.status(dir, false).catch(() => null))?.changes ?? [];
      return { ...empty, exists: true, isRepo: true, files: changes.length, sample: changes.slice(0, 8).map((c) => c.file), branch: project?.branch ?? null, remotes: project?.remotes ?? [] };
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


  async #git(dir: string, args: readonly string[]): Promise<string> {
    const run = await runGit(['-C', dir, ...args], { timeoutMs: 60_000 });
    if (run.code !== 0) throw new Error((run.stderr || run.stdout).trim() || `git ${args[0]} falló.`);
    return run.stdout;
  }

  async inspect(dir: string): Promise<LocalProject | null> {
    const [remotes, branch] = await Promise.all([
      runGit(['-C', dir, 'config', '--get-regexp', '^remote\\..*\\.url$']),
      runGit(['-C', dir, 'symbolic-ref', '--quiet', '--short', 'HEAD']),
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
    };
  }
}
