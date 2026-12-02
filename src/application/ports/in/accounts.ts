import type { CreateMirrorView, MigrationView } from './mirrors.ts';

// Cuentas de las plataformas y pasar sus repositorios a Minigit (de uno en uno o muchos a la vez).

export interface AccountView {
  readonly platform: string;
  readonly label: string;
  // Tiene credenciales para git.
  readonly configured: boolean;
  // Puede usar la API de la plataforma (crear repositorios, listarlos...).
  readonly automate: boolean;
  // La cuenta del token, si se pudo consultar.
  readonly account: { readonly login: string; readonly name: string } | null;
  // Por qué no se pudo consultar (token caducado, sin permisos...).
  readonly error: string | null;
  // Los permisos que le faltan al token y cómo se arregla; null si el servicio no deja saberlo.
  readonly permissions: TokenPermissionsView | null;
}

export interface TokenPermissionsView {
  // feature: la única función que lo necesita (delete: Borrar); null si lo necesita todo.
  readonly missing: readonly { readonly name: string; readonly why: string; readonly feature: 'delete' | null }[];
  readonly howToFix: string;
}

export interface PlatformRepositoryView {
  readonly fullName: string;
  readonly name: string;
  readonly owner: string;
  readonly private: boolean;
  readonly description: string;
  readonly remote: string;
  readonly webUrl: string;
  readonly updatedAt: string;
  readonly defaultBranch: string | null;
  readonly archived: boolean;
  // El espejo que ya usa este repositorio, si alguno.
  readonly mirror: string | null;
}

export interface AdoptRepositoryInput {
  // La plataforma y el repositorio que ya existe.
  readonly platform: string;
  readonly remote: string;
  // Nombre del espejo.
  readonly name: string;
  // Nombre de los repositorios nuevos (por defecto, el del espejo): el original, con sus mayúsculas.
  readonly repositoryName?: string | undefined;
  // Dónde crear (o reutilizar) los demás repositorios.
  readonly targets: readonly { readonly platform: string; readonly owner?: string | undefined }[];
  readonly private: boolean;
  readonly description?: string | undefined;
}

export interface AdoptRepositoryView extends CreateMirrorView {
  readonly migration: MigrationView;
}

export interface ListAccounts {
  execute(): Promise<AccountView[]>;
}

export interface ListPlatformRepositories {
  execute(input: { platform: string }): Promise<PlatformRepositoryView[]>;
}

// Convierte en espejo un repositorio que ya existe: crea los de las demás plataformas y hace la primera migración.
export interface AdoptRepository {
  execute(input: AdoptRepositoryInput): Promise<AdoptRepositoryView>;
}

export interface AdoptBatchItemView {
  readonly remote: string;
  // Nombre del repositorio en su plataforma (propietario/nombre).
  readonly fullName: string;
  // Nombre del espejo (el pedido, o uno libre si ya estaba usado).
  readonly name: string;
  // waiting: en cola; skipped: ya era un espejo; cancelled: no se hizo porque se canceló.
  readonly state: 'waiting' | 'running' | 'ok' | 'warn' | 'error' | 'skipped' | 'cancelled';
  readonly detail: string;
}

export interface AdoptBatchView {
  readonly platform: string;
  readonly label: string;
  readonly targets: readonly string[];
  readonly status: 'running' | 'done' | 'cancelled';
  readonly total: number;
  // Cuántos ya han terminado (bien, con avisos, con error o saltados).
  readonly finished: number;
  readonly startedAt: string;
  readonly finishedAt: string | null;
  readonly items: readonly AdoptBatchItemView[];
}

export interface AdoptBatchInput {
  readonly platform: string;
  // archived: está archivado en su plataforma; sus copias nuevas también se archivan (quedan igual).
  readonly repos: readonly { readonly remote: string; readonly fullName: string; readonly name: string; readonly private: boolean; readonly description?: string | undefined; readonly archived?: boolean | undefined }[];
  readonly targets: readonly { readonly platform: string; readonly owner?: string | undefined }[];
}

// Convertir muchos repositorios de una cuenta en espejos de una vez: se hace en segundo plano, uno tras otro, y
// se consulta su progreso. Solo una conversión a la vez.
export interface AdoptBatch {
  start(input: AdoptBatchInput): Promise<AdoptBatchView>;
  // La que está en marcha, o la última que terminó (null si no ha habido ninguna).
  current(): Promise<AdoptBatchView | null>;
  // Termina el repositorio que está en curso y no empieza más.
  cancel(): Promise<AdoptBatchView>;
}
