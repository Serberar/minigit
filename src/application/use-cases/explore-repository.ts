import { DomainError } from '../../domain/errors.ts';
import { branchName, mirrorName, type CommitSha, type MirrorName } from '../../domain/values.ts';
import type {
  CommitDetailView,
  ExploreRepository,
  FileView,
  LogView,
  RawFileView,
  RefsView,
  TreeView,
} from '../ports/in/minigit.ts';
import type { LocalRepositories } from '../ports/out/local-repositories.ts';
import type { MirrorCatalog } from '../ports/out/mirror-catalog.ts';
import type { RepositoryBrowser } from '../ports/out/repository-browser.ts';

export interface ExploreRepositoryDeps {
  readonly catalog: MirrorCatalog;
  readonly repositories: LocalRepositories;
  readonly browser: RepositoryBrowser;
}

export const LOG_PAGE = 30;
// Lo que se muestra de un archivo y de las diferencias de un commit; lo demás se descarga.
export const FILE_LIMIT = 1024 * 1024;
export const PATCH_LIMIT = 2 * 1024 * 1024;
// README o, en proyectos en español, LEEME (con o sin tilde). Si hay varios, gana el README.
const README = /^(readme|leeme|léeme)(\.(md|markdown|txt|rst))?$/i;
const SHA = /^[0-9a-f]{4,40}$/;
// Caracteres de control: no caben en una ruta que se vaya a mostrar ni a pasar a git.
const CONTROL = /[\u0000-\u001f\u007f]/;

// Explorador del repositorio de un espejo. Valida todo lo que llega de fuera (rama, ruta, commit) antes de
// pasárselo al adaptador de git: solo lee lo que está en el repositorio de Minigit.
export class ExploreRepositoryUseCase implements ExploreRepository {
  readonly #deps: ExploreRepositoryDeps;

  constructor(deps: ExploreRepositoryDeps) {
    this.#deps = deps;
  }

  async refs(input: { mirror: string }): Promise<RefsView> {
    const name = await this.#mirror(input.mirror);
    const refs = await this.#deps.browser.refs(name);
    const view = (r: (typeof refs)[number]) => ({ name: r.name, commit: r.commit, date: r.date, subject: r.subject, author: r.author });
    return {
      defaultBranch: await this.#deps.repositories.defaultBranch(name),
      branches: refs.filter((r) => r.kind === 'branch').map(view),
      tags: refs.filter((r) => r.kind === 'tag').map(view),
    };
  }

  async log(input: { mirror: string; ref?: string | undefined; path?: string | undefined; skip?: number | undefined }): Promise<LogView> {
    const name = await this.#mirror(input.mirror);
    const { ref, commit } = await this.#resolve(name, input.ref);
    const path = validPath(input.path ?? '');
    const skip = Math.max(0, Math.min(Math.trunc(Number(input.skip ?? 0)) || 0, 1_000_000));
    const { commits, more } = await this.#deps.browser.log(name, commit, { skip, limit: LOG_PAGE, path });
    return { ref, commit, path, commits: commits.map((c) => ({ ...c })), more };
  }

  async commit(input: { mirror: string; sha: string }): Promise<CommitDetailView> {
    const name = await this.#mirror(input.mirror);
    if (!SHA.test(input.sha)) throw DomainError.validation('Commit no válido.');
    const sha = await this.#deps.browser.resolve(name, input.sha);
    const detail = sha ? await this.#deps.browser.commit(name, sha, PATCH_LIMIT) : null;
    if (!detail) throw DomainError.notFound(`El repositorio no tiene el commit ${input.sha}.`);
    return { ...detail.info, files: detail.files.map((f) => ({ ...f })), patch: detail.patch, truncated: detail.truncated };
  }

  async tree(input: { mirror: string; ref?: string | undefined; path?: string | undefined }): Promise<TreeView> {
    const name = await this.#mirror(input.mirror);
    const { ref, commit } = await this.#resolve(name, input.ref);
    const path = validPath(input.path ?? '');
    const entries = await this.#deps.browser.tree(name, commit, path);
    if (!entries) throw DomainError.notFound(`No existe la carpeta ${path || '/'} en ${ref}.`);
    const readmeEntry = entries
      .filter((e) => e.type === 'blob' && README.test(e.name))
      .sort((a, b) => Number(!/^readme/i.test(a.name)) - Number(!/^readme/i.test(b.name)))[0];
    const readme = readmeEntry ? await this.#file(name, ref, commit, readmeEntry.path) : null;
    return { ref, commit, path, entries: entries.map((e) => ({ ...e })), readme };
  }

  async file(input: { mirror: string; ref?: string | undefined; path: string }): Promise<FileView> {
    const name = await this.#mirror(input.mirror);
    const { ref, commit } = await this.#resolve(name, input.ref);
    const path = validPath(input.path);
    if (!path) throw DomainError.validation('Falta la ruta del archivo.');
    const view = await this.#file(name, ref, commit, path);
    if (!view) throw DomainError.notFound(`No existe el archivo ${path} en ${ref}.`);
    return view;
  }

  async raw(input: { mirror: string; ref?: string | undefined; path: string }): Promise<RawFileView> {
    const name = await this.#mirror(input.mirror);
    const { ref, commit } = await this.#resolve(name, input.ref);
    const path = validPath(input.path);
    const raw = path ? await this.#deps.browser.raw(name, commit, path) : null;
    if (!raw) throw DomainError.notFound(`No existe el archivo ${path} en ${ref}.`);
    return { name: path.split('/').pop() ?? path, size: raw.size, data: raw.data };
  }

  async #file(name: MirrorName, ref: string, commit: CommitSha, path: string): Promise<FileView | null> {
    const blob = await this.#deps.browser.blob(name, commit, path, FILE_LIMIT);
    return blob ? { ref, commit, path, ...blob } : null;
  }

  async #mirror(raw: string): Promise<MirrorName> {
    const name = mirrorName(raw);
    if (!(await this.#deps.catalog.get(name))) throw DomainError.notFound(`No existe el espejo ${name}.`);
    return name;
  }

  // Una rama o etiqueta (con las reglas de los nombres de git) o un commit; sin nada, la rama por defecto.
  async #resolve(name: MirrorName, raw: string | undefined): Promise<{ ref: string; commit: CommitSha }> {
    let ref = raw?.trim() ?? '';
    if (!ref) {
      ref = (await this.#deps.repositories.defaultBranch(name)) ?? '';
      if (!ref) throw DomainError.notFound('El repositorio todavía está vacío.');
    }
    if (!SHA.test(ref)) branchName(ref);
    const commit = await this.#deps.browser.resolve(name, ref);
    if (!commit) {
      if (!raw) throw DomainError.notFound('El repositorio todavía está vacío.');
      throw DomainError.notFound(`No existe ${ref} en el repositorio.`);
    }
    return { ref, commit };
  }
}

// Ruta relativa dentro del repositorio: sin subir de carpeta, sin partes vacías ni caracteres de control.
export function validPath(raw: string): string {
  const value = raw.replace(/^\/+|\/+$/g, '');
  if (!value) return '';
  const parts = value.split('/');
  if (value.length > 4096 || CONTROL.test(value) || value.includes('\\') || parts.some((p) => p === '' || p === '.' || p === '..')) {
    throw DomainError.validation('Ruta no válida.');
  }
  return value;
}
