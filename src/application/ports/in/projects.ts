import type { PlatformRepositoryView, TokenPermissionsView } from './accounts.ts';
import type { OutcomeView } from './mirrors.ts';

// Inicio: el panel de tus proyectos.

// Cómo está un proyecto de Minigit en un servicio (o en conjunto): al día, con un cambio que falta por
// copiar (pending/outdated), con cambios distintos (diverged) o todavía vacío (empty).
export type ProjectState = 'ok' | 'pending' | 'diverged' | 'outdated' | 'empty';

export interface ProjectMirrorView {
  readonly name: string;
  readonly description: string;
  readonly state: ProjectState;
  readonly targets: readonly { readonly platform: string; readonly label: string; readonly state: ProjectState }[];
  // La carpeta de este ordenador conectada a este proyecto, si se conoce.
  readonly folder: string | null;
  // Según sus repositorios en los servicios (null si no se sabe).
  readonly archived: boolean | null;
  readonly private: boolean | null;
  // Dirección para conectar una carpeta (git remote / git clone).
  readonly pushUrl: string;
}

export interface ProjectRepositoryView extends PlatformRepositoryView {
  readonly platform: string;
  readonly label: string;
  // De la cuenta conectada (no de una organización ni de otra persona).
  readonly mine: boolean;
  // Otras cuentas con un repositorio del mismo nombre que aún no está en Minigit.
  readonly alsoIn: readonly string[];
  // Lo ocultó el usuario (no estorba en su pestaña).
  readonly hidden: boolean;
  // La carpeta de este ordenador donde está descargado, si se conoce.
  readonly folder: string | null;
}

export interface ProjectsView {
  // Las cuentas con las que Minigit puede listar repositorios (una pestaña cada una).
  readonly accounts: readonly { readonly platform: string; readonly label: string; readonly login: string | null; readonly error: string | null; readonly permissions: TokenPermissionsView | null }[];
  readonly mirrors: readonly ProjectMirrorView[];
  readonly repositories: readonly ProjectRepositoryView[];
  // Minigit funciona en este equipo (hay carpetas que conectar) y si ya ha buscado los proyectos del disco.
  readonly local: boolean;
  readonly scanning: boolean;
}

// Inicio: todos tus proyectos, los que lleva Minigit y los que están en cada cuenta.
export interface Projects {
  // refresh: vuelve a preguntar a los servicios en lugar de usar lo de hace un momento.
  list(input: { refresh?: boolean | undefined }): Promise<ProjectsView>;
  // Archiva o desarchiva, o lo hace privado o público: un proyecto de Minigit (en todos sus servicios) o un
  // repositorio de una cuenta.
  change(input: { mirror?: string | undefined; platform?: string | undefined; remote?: string | undefined; archived?: boolean | undefined; private?: boolean | undefined }): Promise<{ outcomes: readonly OutcomeView[] }>;
  // Oculta o vuelve a mostrar repositorios en Inicio (solo en Minigit: no cambia nada en los servicios).
  setHidden(input: { remotes: readonly string[]; hidden: boolean }): Promise<void>;
}

// Un proyecto de Minigit (se borra en todos sus servicios y en Minigit) o un repositorio de una cuenta.
export interface DeleteItem {
  readonly mirror?: string | undefined;
  readonly platform?: string | undefined;
  readonly remote?: string | undefined;
}

export interface DeletedView {
  // Nombre del proyecto o del repositorio.
  readonly name: string;
  // Se borró en todas partes.
  readonly deleted: boolean;
  readonly outcomes: readonly OutcomeView[];
}

// Borrar de verdad repositorios en los servicios, con una clave que el usuario pone una vez en Ajustes.
export interface DeleteEverywhere {
  keyStatus(): Promise<{ set: boolean }>;
  // Para cambiarla hay que dar la de ahora.
  setKey(input: { key: string; current?: string | undefined }): Promise<void>;
  execute(input: { key: string; items: readonly DeleteItem[] }): Promise<{ results: readonly DeletedView[] }>;
}
