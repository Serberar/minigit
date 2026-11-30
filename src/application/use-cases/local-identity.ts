import { DomainError } from '../../domain/errors.ts';
import { plainText } from '../../domain/values.ts';
import type { LocalIdentity, LocalIdentityView, ProjectIdentityView } from '../ports/in/minigit.ts';
import type { ConnectorCatalog } from '../ports/out/connector-catalog.ts';
import type { GitIdentity, LocalIdentityStore } from '../ports/out/local-identity.ts';
import type { LocalWorkspace } from '../ports/out/local-workspace.ts';
import type { PlatformApi } from '../ports/out/platform-api.ts';

export interface LocalIdentityDeps {
  // Minigit escucha solo en este equipo: si no, nada de esto existe.
  readonly enabled: boolean;
  readonly store: LocalIdentityStore;
  readonly workspace: LocalWorkspace;
  // Los proyectos encontrados: solo se cambia la identidad de esos.
  readonly projects: { known(dir: string): boolean; refresh(dir: string): Promise<void> };
  readonly connectors: ConnectorCatalog;
  readonly api: PlatformApi;
  // Nombre de este ordenador, para el título de las claves subidas.
  readonly machine: string;
}

// Nombre de git: sin caracteres de control ni los que git no admite.
const NAME = /^[^\u0000-\u001f<>"\\]{1,100}$/;
const EMAIL = /^[^\s<>"\\@]{1,100}@[^\s<>"\\@]{1,100}$/;
const ALIAS = /^[a-z0-9][a-z0-9._-]{0,39}$/;
const HOST = /^[a-z0-9][a-z0-9.-]{0,252}(:\d{1,5})?$/i;
// Carpeta absoluta, sin comodines (git la usa como patrón) ni comillas.
const FOLDER = /^(?:[a-zA-Z]:[\\/]|\/)[^\u0000-\u001f"*?[\]]{0,500}$/;
const message = (error: unknown) => plainText(error instanceof Error ? error.message : String(error), 300);

// La identidad de git (nombre y correo de los commits) global, por carpeta y por proyecto, y una clave SSH por
// cuenta, con su alias, que se puede subir a la plataforma y probar.
export class LocalIdentityUseCase implements LocalIdentity {
  readonly #deps: LocalIdentityDeps;

  constructor(deps: LocalIdentityDeps) {
    this.#deps = deps;
  }

  async get(): Promise<LocalIdentityView> {
    this.#check();
    const { store, connectors, api } = this.#deps;
    const [global, folders, keys] = await Promise.all([store.globalIdentity(), store.folderIdentities(), store.sshKeys()]);
    return {
      global: this.#clean(global),
      folders: folders.map((f) => ({ folder: plainText(f.folder, 600), ...this.#clean(f) })),
      keys: keys.map((k) => ({
        alias: k.alias,
        host: plainText(k.host, 300),
        keyFile: plainText(k.keyFile, 600),
        publicKey: k.publicKey === null ? null : plainText(k.publicKey, 2000),
        cloneExample: `git@${k.alias}:usuario/repositorio.git`,
      })),
      platforms: connectors.list().map((c) => ({ platform: c.id, label: c.label, host: hostOf(c.urlExample), canUpload: c.configured && api.canAutomate(c.id) })),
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

  async createKey(input: { alias: string; host: string; email: string }): Promise<LocalIdentityView> {
    this.#check();
    const alias = input.alias.trim().toLowerCase();
    const host = input.host.trim().toLowerCase();
    const email = input.email.trim();
    if (!ALIAS.test(alias)) throw DomainError.validation('El alias solo puede llevar minúsculas, números, puntos, guiones y guiones bajos (hasta 40).');
    if (!HOST.test(host)) throw DomainError.validation(`Servidor no válido: "${input.host}".`);
    if (!EMAIL.test(email)) throw DomainError.validation('Indica un correo válido (va como comentario de la clave).');
    await this.#do(() => this.#deps.store.createSshKey(alias, host, email));
    return this.get();
  }

  async uploadKey(input: { alias: string; platform: string }): Promise<{ platform: string; label: string }> {
    this.#check();
    const connector = this.#deps.connectors.list().find((c) => c.id === input.platform);
    if (!connector) throw DomainError.notFound(`No hay una plataforma ${input.platform}.`);
    if (!connector.configured || !this.#deps.api.canAutomate(connector.id)) throw DomainError.conflict(`${connector.label} no tiene token: no se puede subir la clave desde aquí.`);
    const key = (await this.#deps.store.sshKeys()).find((k) => k.alias === input.alias);
    if (!key) throw DomainError.notFound(`No hay una clave con el alias ${input.alias}.`);
    if (!key.publicKey) throw DomainError.conflict(`Falta el archivo ${key.keyFile}.pub.`);
    await this.#do(() => this.#deps.api.addSshKey(connector.id, `Minigit ${key.alias} (${plainText(this.#deps.machine, 60)})`, key.publicKey!));
    return { platform: connector.id, label: connector.label };
  }

  async testKey(input: { alias: string }): Promise<{ ok: boolean; message: string }> {
    this.#check();
    let result;
    try {
      result = await this.#deps.store.testSshKey(input.alias);
    } catch (error) {
      throw DomainError.notFound(message(error));
    }
    return { ok: result.ok, message: plainText(result.message, 300) };
  }

  async removeKey(input: { alias: string }): Promise<LocalIdentityView> {
    this.#check();
    await this.#do(() => this.#deps.store.removeSshKey(input.alias));
    return this.get();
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

function hostOf(example: string): string {
  try {
    return new URL(example).hostname;
  } catch {
    return '';
  }
}
