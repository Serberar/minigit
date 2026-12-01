import { DomainError } from '../../domain/errors.ts';
import { plainText } from '../../domain/values.ts';
import type { LocalIdentity, LocalIdentityView, ProjectIdentityView } from '../ports/in/minigit.ts';
import type { GitIdentity, LocalIdentityStore } from '../ports/out/local-identity.ts';
import type { LocalWorkspace } from '../ports/out/local-workspace.ts';

export interface LocalIdentityDeps {
  // Minigit escucha solo en este equipo: si no, nada de esto existe.
  readonly enabled: boolean;
  readonly store: LocalIdentityStore;
  readonly workspace: LocalWorkspace;
  // Los proyectos encontrados: solo se cambia la identidad de esos.
  readonly projects: { known(dir: string): boolean; refresh(dir: string): Promise<void> };
}

// Nombre de git: sin caracteres de control ni los que git no admite.
const NAME = /^[^\u0000-\u001f<>"\\]{1,100}$/;
const EMAIL = /^[^\s<>"\\@]{1,100}@[^\s<>"\\@]{1,100}$/;
// Carpeta absoluta, sin comodines (git la usa como patrón) ni comillas.
const FOLDER = /^(?:[a-zA-Z]:[\\/]|\/)[^\u0000-\u001f"*?[\]]{0,500}$/;
const message = (error: unknown) => plainText(error instanceof Error ? error.message : String(error), 300);

// La identidad de git (nombre y correo de los commits) global, por carpeta y por proyecto.
export class LocalIdentityUseCase implements LocalIdentity {
  readonly #deps: LocalIdentityDeps;

  constructor(deps: LocalIdentityDeps) {
    this.#deps = deps;
  }

  async get(): Promise<LocalIdentityView> {
    this.#check();
    const { store } = this.#deps;
    const [global, folders] = await Promise.all([store.globalIdentity(), store.folderIdentities()]);
    return {
      global: this.#clean(global),
      folders: folders.map((f) => ({ folder: plainText(f.folder, 600), ...this.#clean(f) })),
    };
  }

  async setGlobal(input: { name: string; email: string }): Promise<LocalIdentityView> {
    this.#check();
    const value = identity(input, true);
    await this.#do(() => this.#deps.store.setGlobalIdentity(value));
    return this.get();
  }

  async setFolder(input: { folder: string; name: string; email: string }): Promise<LocalIdentityView> {
    this.#check();
    const folder = input.folder.trim();
    if (!FOLDER.test(folder)) throw DomainError.validation('Indica la ruta completa de una carpeta (sin *, ? ni corchetes).');
    const value = identity(input, true);
    await this.#do(() => this.#deps.store.setFolderIdentity(folder, value));
    return this.get();
  }

  async removeFolder(input: { folder: string }): Promise<LocalIdentityView> {
    this.#check();
    await this.#do(() => this.#deps.store.removeFolderIdentity(input.folder.trim()));
    return this.get();
  }

  async project(input: { path: string }): Promise<ProjectIdentityView> {
    this.#project(input.path);
    const own = await this.#deps.store.projectIdentity(input.path);
    const p = await this.#deps.workspace.inspect(input.path);
    return { path: input.path, own: this.#clean(own), effective: this.#clean({ name: p?.userName ?? '', email: p?.userEmail ?? '' }) };
  }

  async setProject(input: { path: string; name: string; email: string }): Promise<ProjectIdentityView> {
    this.#project(input.path);
    const value = identity(input, false);
    await this.#do(() => this.#deps.store.setProjectIdentity(input.path, value));
    await this.#deps.projects.refresh(input.path);
    return this.project(input);
  }

  #clean(i: GitIdentity): GitIdentity {
    return { name: plainText(i.name, 200), email: plainText(i.email, 200) };
  }

  async #do(work: () => Promise<unknown>): Promise<void> {
    try {
      await work();
    } catch (error) {
      throw DomainError.conflict(message(error));
    }
  }

  #project(dir: string): void {
    this.#check();
    if (!this.#deps.projects.known(dir)) throw DomainError.validation('Ese proyecto no está entre los encontrados en este equipo: búscalo primero.');
  }

  #check(): void {
    if (!this.#deps.enabled) throw DomainError.notFound('Esto solo está disponible con Minigit funcionando en este equipo.');
  }
}

function identity(input: { name: string; email: string }, required: boolean): GitIdentity {
  const name = input.name.trim();
  const email = input.email.trim();
  if ((required || name) && !NAME.test(name)) throw DomainError.validation('Indica un nombre (hasta 100 caracteres, sin < > " ni \\).');
  if ((required || email) && !EMAIL.test(email)) throw DomainError.validation('Indica un correo válido.');
  return { name, email };
}

