import { existsSync } from 'node:fs';
import { chmod, mkdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { LocalBranch, LocalRepositories } from '../../../application/ports/out/local-repositories.ts';
import { branchName, commitSha, plainText, type BranchName, type CommitSha, type MirrorName, type TagName } from '../../../domain/values.ts';
import { bareRepositoryPath } from './bare-path.ts';
import { readBranchRefs } from './branch-refs.ts';
import { runGit } from './run-git.ts';

export interface BareRepositoryProvisionerOptions {
  readonly reposDir: string;
  // Dirección del servidor de Minigit a la que avisa el hook post-receive.
  readonly serverUrl: string;
  // Archivo con la cabecera de autenticación del hook ("Authorization: Bearer ..."). Se lee en cada push,
  // así el token no queda escrito en el hook ni aparece en la línea de comandos.
  readonly hookHeaderFile: string;
  // Dirección pública del servidor. Si existe, la dirección para hacer push es <publicUrl>/git/<espejo>.git.
  readonly publicUrl?: string | null;
}

const BUSY_FILE = 'minigit-busy';
// Mientras existe, el proyecto está archivado: no admite push (las plataformas tampoco los aceptarían).
const ARCHIVED_FILE = 'minigit-archivado';

// Rechaza cualquier push mientras el repositorio está ocupado (por ejemplo, durante la primera migración).
const PRE_RECEIVE = [
  '#!/bin/sh',
  '# Generado por Minigit: rechaza los push mientras el repositorio está ocupado o si el proyecto está archivado.',
  `if [ -f "\${GIT_DIR:-.}/${ARCHIVED_FILE}" ]; then`,
  "  printf 'Minigit: este proyecto está archivado, así que no admite cambios. Desarchívalo en Minigit (Inicio) y vuelve a hacer push.\\n'",
  '  exit 1',
  'fi',
  `if [ -f "\${GIT_DIR:-.}/${BUSY_FILE}" ]; then`,
  `  printf 'Minigit: %s\\n' "$(cat "\${GIT_DIR:-.}/${BUSY_FILE}")"`,
  '  exit 1',
  'fi',
  'exit 0',
  '',
].join('\n');

// Cadena entre comillas simples para sh: cualquier carácter es literal; la comilla se cierra, se escapa y se reabre.
function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

// Crea un repositorio bare por espejo con un hook post-receive que avisa a Minigit de cada push
// y muestra su respuesta en la salida del `git push` del usuario.
export class BareRepositoryProvisioner implements LocalRepositories {
  readonly #reposDir: string;
  readonly #serverUrl: string;
  readonly #hookHeaderFile: string;
  readonly #publicUrl: string | null;

  constructor(options: BareRepositoryProvisionerOptions) {
    const url = new URL(options.serverUrl);
    if (!/^https?:$/.test(url.protocol)) throw new Error(`Dirección del servidor no válida para el hook: ${options.serverUrl}`);
    const headerFile = path.resolve(options.hookHeaderFile).split(path.sep).join('/');
    if (/[\n\r]/.test(headerFile)) throw new Error('La ruta de datos no puede contener saltos de línea.');
    this.#reposDir = path.resolve(options.reposDir);
    this.#serverUrl = url.origin + url.pathname.replace(/\/+$/, '');
    this.#hookHeaderFile = headerFile;
    this.#publicUrl = options.publicUrl ?? null;
  }

  async provision(name: MirrorName): Promise<void> {
    const dir = bareRepositoryPath(this.#reposDir, name);
    const existed = existsSync(dir);
    try {
      await this.#create(dir, name);
    } catch (error) {
      // No deja un repositorio a medias que luego confunda a otro registro.
      if (!existed) await rm(dir, { recursive: true, force: true }).catch(() => undefined);
      throw error;
    }
  }

  // El objeto tiene que ser un commit: una etiqueta anotada apunta a uno, pero no se puede poner en una rama.
  async hasCommit(name: MirrorName, commit: CommitSha): Promise<boolean> {
    const run = await runGit(['cat-file', '-t', commit], { cwd: bareRepositoryPath(this.#reposDir, name) });
    return run.code === 0 && run.stdout.trim() === 'commit';
  }

  async branchHead(name: MirrorName, branch: BranchName): Promise<CommitSha | null> {
    const dir = bareRepositoryPath(this.#reposDir, name);
    if (!existsSync(dir)) return null;
    const sha = (await readBranchRefs(dir)).get(branch);
    return sha ? commitSha(sha) : null;
  }

  async isAncestor(name: MirrorName, ancestor: CommitSha, descendant: CommitSha): Promise<boolean> {
    const run = await runGit(['merge-base', '--is-ancestor', ancestor, descendant], { cwd: bareRepositoryPath(this.#reposDir, name) });
    return run.code === 0;
  }

  async commitsOnlyIn(name: MirrorName, commit: CommitSha, exclude: CommitSha, limit: number) {
    const cwd = bareRepositoryPath(this.#reposDir, name);
    const range = [commit, `^${exclude}`, '--'];
    const count = await runGit(['rev-list', '--count', ...range], { cwd });
    if (count.code !== 0) throw new Error(`No se pudo comparar ${commit} con ${exclude}.`);
    // Separadores de control: no pueden aparecer en el asunto ni en el autor tal como los da git.
    const log = await runGit(['log', `-n${limit}`, '--format=%H%x1f%s%x1f%an%x1f%aI%x1e', ...range], { cwd });
    if (log.code !== 0) throw new Error(`No se pudo leer la historia de ${commit}.`);
    const commits = log.stdout
      .split('\x1e')
      .map((r) => r.trim())
      .filter(Boolean)
      .map((r) => {
        const [sha = '', subject = '', author = '', date = ''] = r.split('\x1f');
        return { sha: commitSha(sha), subject: plainText(subject, 200), author: plainText(author, 100), date };
      });
    return { total: Number(count.stdout.trim()) || 0, commits };
  }

  async defaultBranch(name: MirrorName): Promise<BranchName | null> {
    const run = await runGit(['symbolic-ref', '-q', 'HEAD'], { cwd: bareRepositoryPath(this.#reposDir, name) });
    const ref = run.stdout.trim();
    if (run.code !== 0 || !ref.startsWith('refs/heads/')) return null;
    try {
      return branchName(ref.slice('refs/heads/'.length));
    } catch {
      return null;
    }
  }

  async setDefaultBranch(name: MirrorName, branch: BranchName): Promise<void> {
    const run = await runGit(['symbolic-ref', 'HEAD', `refs/heads/${branch}`], { cwd: bareRepositoryPath(this.#reposDir, name) });
    if (run.code !== 0) throw new Error(`No se pudo cambiar la rama por defecto: ${run.stderr.trim()}`);
  }

  async tagTarget(name: MirrorName, tag: TagName): Promise<string | null> {
    const run = await runGit(['rev-parse', '--verify', '-q', `refs/tags/${tag}`], { cwd: bareRepositoryPath(this.#reposDir, name) });
    return run.code === 0 ? run.stdout.trim() : null;
  }

  async deleteRef(name: MirrorName, ref: string, expected: string): Promise<boolean> {
    const cwd = bareRepositoryPath(this.#reposDir, name);
    const run = await runGit(['update-ref', '-d', ref, expected], { cwd });
    if (run.code !== 0) return false;
    if (ref.startsWith('refs/heads/')) {
      // Lo traído de cada plataforma para esa rama: refs/minigit/incoming/<plataforma>/<rama>.
      const branch = ref.slice('refs/heads/'.length);
      const list = await runGit(['for-each-ref', '--format=%(refname)', 'refs/minigit/incoming/'], { cwd });
      for (const incoming of list.stdout.split(/\r?\n/)) {
        const rest = incoming.trim().slice('refs/minigit/incoming/'.length);
        if (rest.slice(rest.indexOf('/') + 1) === branch && rest.includes('/')) await runGit(['update-ref', '-d', incoming.trim()], { cwd });
      }
    }
    return true;
  }

  // update-ref con el valor anterior esperado: git solo cambia la rama si sigue ahí (40 ceros: si no existe).
  async advanceBranch(name: MirrorName, branch: BranchName, to: CommitSha, from: CommitSha | null): Promise<boolean> {
    const run = await runGit(['update-ref', `refs/heads/${branch}`, to, from ?? '0'.repeat(to.length)], {
      cwd: bareRepositoryPath(this.#reposDir, name),
    });
    return run.code === 0;
  }

  async setBusy(name: MirrorName, reason: string | null): Promise<void> {
    const marker = path.join(bareRepositoryPath(this.#reposDir, name), BUSY_FILE);
    if (reason === null) await rm(marker, { force: true });
    else await writeFile(marker, `${reason.replace(/[\r\n]+/g, ' ')}\n`, 'utf8');
  }

  async setArchived(name: MirrorName, archived: boolean): Promise<void> {
    const dir = bareRepositoryPath(this.#reposDir, name);
    if (!existsSync(dir)) return;
    const marker = path.join(dir, ARCHIVED_FILE);
    if (archived === existsSync(marker)) return;
    if (archived) await writeFile(marker, 'archivado\n', 'utf8');
    else await rm(marker, { force: true });
  }

  async isBusy(name: MirrorName): Promise<boolean> {
    return existsSync(path.join(bareRepositoryPath(this.#reposDir, name), BUSY_FILE));
  }

  async rename(from: MirrorName, to: MirrorName): Promise<void> {
    const target = bareRepositoryPath(this.#reposDir, to);
    if (existsSync(target)) throw new Error(`Ya existe un repositorio local llamado ${to}.`);
    await rename(bareRepositoryPath(this.#reposDir, from), target);
  }

  async remove(name: MirrorName): Promise<void> {
    await rm(bareRepositoryPath(this.#reposDir, name), { recursive: true, force: true });
  }

  async reset(name: MirrorName): Promise<void> {
    await rm(bareRepositoryPath(this.#reposDir, name), { recursive: true, force: true });
    await this.provision(name);
  }

  async #create(dir: string, name: MirrorName): Promise<void> {
    await mkdir(this.#reposDir, { recursive: true });
    const init = await runGit(['init', '--bare', '--initial-branch=main', dir]);
    if (init.code !== 0) throw new Error(`No se pudo crear el repositorio local: ${init.stderr.trim()}`);

    const hooksDir = path.join(dir, 'hooks');
    const settings: [string, string][] = [
      // Un core.hooksPath global anularía el hook: se fija el de este repositorio.
      ['core.hooksPath', hooksDir.split(path.sep).join('/')],
      // Minigit nunca reescribe ni borra historia: lo mismo exige a quien le hace push.
      ['receive.denyNonFastForwards', 'true'],
      ['receive.denyDeletes', 'true'],
      // Las ramas traídas de las plataformas (refs/minigit/...) son internas: no se anuncian a quien
      // clona o hace push, ni se pueden tocar desde fuera.
      ['uploadpack.hideRefs', 'refs/minigit'],
      ['receive.hideRefs', 'refs/minigit'],
    ];
    for (const [key, value] of settings) {
      const run = await runGit(['config', key, value], { cwd: dir });
      if (run.code !== 0) throw new Error(`No se pudo configurar el repositorio local: ${run.stderr.trim()}`);
    }
    for (const [file, script] of [
      ['pre-receive', PRE_RECEIVE],
      ['post-receive', this.#hookScript(name)],
    ] as const) {
      const hook = path.join(hooksDir, file);
      await writeFile(hook, script, { encoding: 'utf8' });
      await chmod(hook, 0o755);
    }
  }

  async listBranches(name: MirrorName): Promise<LocalBranch[]> {
    // Sin repositorio (por ejemplo, borrado a mano) no hay ramas: la vista del espejo no debe romperse.
    const dir = bareRepositoryPath(this.#reposDir, name);
    if (!existsSync(dir)) return [];
    const branches: LocalBranch[] = [];
    for (const [ref, sha] of await readBranchRefs(dir)) {
      // Una rama que git admite pero Minigit no (por ejemplo, un nombre larguísimo) no se puede replicar:
      // se ignora aquí, y su push ya avisa del motivo, en lugar de romper la vista de todo el espejo.
      try {
        branches.push({ branch: branchName(ref), commit: commitSha(sha) });
      } catch {
        // ignorada
      }
    }
    return branches.sort((a, b) => a.branch.localeCompare(b.branch));
  }

  pushUrl(name: MirrorName): string {
    if (this.#publicUrl) return `${this.#publicUrl}/git/${name}.git`;
    return bareRepositoryPath(this.#reposDir, name).split(path.sep).join('/');
  }

  #hookScript(name: MirrorName): string {
    const endpoint = `${this.#serverUrl}/api/mirrors/${encodeURIComponent(name)}/receive`;
    return [
      '#!/bin/sh',
      '# Generado por Minigit: avisa al servidor de cada push recibido y muestra su respuesta.',
      `curl -sS --fail-with-body --max-time 3600 -H @${shellQuote(this.#hookHeaderFile)} -H 'Content-Type: text/plain' \\`,
      `  --data-binary @- ${shellQuote(endpoint)} \\`,
      "  || echo 'Minigit: no se pudo avisar al servidor. El cambio está en Minigit y se replicará cuando vuelva a arrancar (o con Sincronizar).'",
      'exit 0',
      '',
    ].join('\n');
  }
}
