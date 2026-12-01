import type { PushResult, SyncEventKind, SyncStatus } from '../../../domain/sync-record.ts';

// Proyectos de Minigit (espejos): cómo están, registrarlos, crearlos, cambiarlos y mantenerlos al día.

export interface ConnectorView {
  readonly id: string;
  readonly label: string;
  readonly configured: boolean;
  readonly urlExample: string;
}

export interface TargetView {
  readonly platform: string;
  readonly label: string;
  readonly remote: string;
}

export interface OutcomeView {
  readonly platform: string;
  readonly label: string;
  readonly result: PushResult;
  readonly detail: string;
}

export interface PendingView {
  readonly commit: string;
  readonly failed: readonly string[];
  readonly outcomes: readonly OutcomeView[];
}

export interface SyncEventView {
  readonly at: string;
  readonly kind: SyncEventKind;
  readonly commit: string;
  readonly status: SyncStatus;
  readonly outcomes: readonly OutcomeView[];
}

export interface BranchView {
  readonly branch: string;
  readonly status: SyncStatus;
  readonly base: string | null;
  readonly pending: PendingView | null;
  readonly history: readonly SyncEventView[];
  // Punta actual de la rama en el repositorio de Minigit (null si allí no existe).
  readonly head: string | null;
  // La rama tiene en Minigit commits que aún no se han intentado replicar (por ejemplo, un push con el
  // servidor apagado). Se arregla sincronizando el espejo.
  readonly outdated: boolean;
}

export interface MirrorView {
  readonly name: string;
  readonly targets: readonly TargetView[];
  readonly pushUrl: string;
  readonly createdAt: string;
  readonly branches: readonly BranchView[];
}

export interface SyncResultView {
  readonly mirror: string;
  readonly branch: string;
  readonly commit: string;
  // true si el commit ya estaba sincronizado y no se envió nada.
  readonly skipped: boolean;
  readonly status: SyncStatus;
  readonly base: string | null;
  readonly outcomes: readonly OutcomeView[];
}

export interface MigrationView {
  readonly mirror: string;
  readonly source: string;
  readonly branches: readonly SyncResultView[];
  // Resultado de copiar las etiquetas en cada plataforma de destino.
  readonly tags: readonly OutcomeView[];
}

export interface TagsResultView {
  readonly mirror: string;
  readonly outcomes: readonly OutcomeView[];
}

export interface TargetInput {
  readonly platform: string;
  readonly remote: string;
}

export interface ListConnectors {
  execute(): Promise<ConnectorView[]>;
}

export interface RegisterMirror {
  execute(input: { name: string; targets: readonly TargetInput[] }): Promise<MirrorView>;
}

export interface ListMirrors {
  execute(): Promise<MirrorView[]>;
}

export interface GetMirror {
  execute(input: { name: string }): Promise<MirrorView>;
}

// Replica una rama. `commit` es el que avisa del cambio (por ejemplo, el hook); se replica la punta
// actual de la rama en Minigit, que puede ser más reciente.
export interface PushChange {
  // recheck: envía a todas las plataformas aunque la rama parezca sincronizada (por ejemplo, porque una
  // plataforma acaba de avisar de un cambio hecho directamente en ella).
  execute(input: { mirror: string; branch: string; commit: string; recheck?: boolean }): Promise<SyncResultView>;
}

export interface RetryPending {
  execute(input: { mirror: string; branch: string }): Promise<SyncResultView>;
}

// Primera migración: copia todas las ramas y etiquetas de la plataforma donde ya está el repositorio
// al resto de plataformas del espejo, y fija la referencia común de cada rama.
export interface MigrateMirror {
  // allowEmpty: un origen sin ramas (repositorio vacío) da una migración vacía en lugar de un error.
  execute(input: { mirror: string; source: string; allowEmpty?: boolean | undefined }): Promise<MigrationView>;
}

// Envía todas las etiquetas del repositorio de Minigit a todas las plataformas del espejo, sin forzar.
// Las etiquetas no tienen estado de sincronización: se pueden reenviar cuando se quiera.
export interface PushTags {
  execute(input: { mirror: string }): Promise<TagsResultView>;
}

export interface SyncMirrorView {
  readonly mirror: string;
  // Una entrada por rama que estaba sin replicar.
  readonly branches: readonly SyncResultView[];
  readonly errors: readonly { readonly branch: string; readonly error: string }[];
}

// Replica todas las ramas del espejo que tienen en Minigit commits sin replicar.
export interface SyncMirror {
  execute(input: { mirror: string }): Promise<SyncMirrorView>;
}

export interface CreateMirrorInput {
  readonly name: string;
  // Nombre de los repositorios en las plataformas, si no es el del espejo (por ejemplo, con las mayúsculas del
  // original: el espejo siempre va en minúsculas).
  readonly repositoryName?: string | undefined;
  readonly private: boolean;
  readonly description?: string;
  // Plataformas donde crear el repositorio; owner: cuenta u organización (vacío: la del token).
  readonly platforms: readonly { readonly platform: string; readonly owner?: string | undefined }[];
  // Un repositorio que ya existe en otra plataforma y forma parte del espejo tal cual (no se crea).
  readonly existing?: { readonly platform: string; readonly remote: string } | undefined;
}

export interface CreatedRepositoryView {
  readonly platform: string;
  readonly label: string;
  readonly remote: string;
  readonly created: boolean;
}

export interface CreateMirrorView {
  readonly mirror: MirrorView;
  readonly repositories: readonly CreatedRepositoryView[];
  readonly notes: readonly string[];
}

// Crea los repositorios en cada plataforma por su API y registra el espejo.
export interface CreateMirror {
  execute(input: CreateMirrorInput): Promise<CreateMirrorView>;
}

// Resultado de editar o renombrar un espejo.
export interface ManageResultView {
  readonly mirror: MirrorView;
  // Ramas reenviadas a las plataformas actuales.
  readonly branches: readonly SyncResultView[];
  readonly notes: readonly string[];
}

// Cambia las plataformas de un espejo (añadir, quitar, cambiar la dirección) y reenvía sus ramas.
export interface EditMirror {
  execute(input: { mirror: string; targets: readonly TargetInput[] }): Promise<ManageResultView>;
}

// Cambia el nombre de un espejo: repositorio, estado y hooks.
export interface RenameMirror {
  execute(input: { mirror: string; name: string }): Promise<ManageResultView>;
}

// Borra un espejo de Minigit. Los repositorios de las plataformas no se tocan.
// confirm tiene que ser el nombre del espejo.
export interface DeleteMirror {
  execute(input: { mirror: string; confirm: string }): Promise<{ deleted: string; notes: string[] }>;
}

export interface ReconcileReport {
  readonly retried: number;
  readonly synced: number;
  readonly pulled: number;
  readonly errors: readonly string[];
}

// Puesta al día periódica: reintentos, lo que no se replicó y, si se pide, cambios en las plataformas.
export interface ReconcileRunView extends ReconcileReport {
  readonly at: string;
  readonly pollPlatforms: boolean;
}

export interface Reconcile {
  execute(input: { pollPlatforms: boolean }): Promise<ReconcileReport>;
  // La última vuelta terminada, o null si aún no ha habido ninguna desde que arrancó Minigit.
  lastRun(): ReconcileRunView | null;
}


// Al arrancar: deja en buen estado lo que una parada a mitad de una operación pudiera haber dejado.
export interface RecoverInterrupted {
  execute(): Promise<{ recovered: string[] }>;
}
