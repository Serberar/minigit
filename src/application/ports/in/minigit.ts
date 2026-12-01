import type { PushResult, SyncEventKind, SyncStatus } from '../../../domain/sync-record.ts';

// Contrato de entrada de Minigit. Los adaptadores de entrada (HTTP, CLI...) solo conocen este archivo.
// Reciben y devuelven datos planos, nunca entidades del dominio. Las plataformas son identificadores
// de conector: el contrato no sabe cuáles existen.

export type { PushResult, SyncEventKind, SyncStatus };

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

// Aviso de una plataforma (webhook) tal como llegó por HTTP.
export interface WebhookInput {
  readonly mirror: string;
  readonly platform: string;
  // Cabeceras en minúsculas.
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
}

// accepted: verificado; el cambio se trae y se replica en segundo plano. ignored: verificado pero no hay nada
// que hacer (prueba, borrado, otro evento). Un aviso con firma no válida lanza un error 'unauthorized'.
export interface WebhookResultView {
  readonly status: 'accepted' | 'ignored';
  readonly detail: string;
}

export interface ReceiveWebhook {
  execute(input: WebhookInput): Promise<WebhookResultView>;
}

// Cómo configurar en cada plataforma el webhook de un espejo.
export interface WebhookConfigView {
  readonly platform: string;
  readonly label: string;
  readonly url: string;
  readonly secret: string;
}

export interface GetWebhooks {
  execute(input: { mirror: string }): Promise<WebhookConfigView[]>;
}

export interface CreateMirrorInput {
  readonly name: string;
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
  // Resultado de configurar los webhooks (vacío si Minigit no tiene dirección pública).
  readonly webhooks: readonly OutcomeView[];
  readonly notes: readonly string[];
}

// Crea los repositorios en cada plataforma por su API, registra el espejo y configura los webhooks.
export interface CreateMirror {
  execute(input: CreateMirrorInput): Promise<CreateMirrorView>;
}

// Crea o actualiza en cada plataforma el webhook que avisa a Minigit.
export interface ConfigureWebhooks {
  execute(input: { mirror: string }): Promise<OutcomeView[]>;
}

// Resultado de editar o renombrar un espejo.
export interface ManageResultView {
  readonly mirror: MirrorView;
  // Ramas reenviadas a las plataformas actuales.
  readonly branches: readonly SyncResultView[];
  // Webhooks creados, actualizados o quitados en las plataformas (si hay API y dirección pública).
  readonly webhooks: readonly OutcomeView[];
  readonly notes: readonly string[];
}

// Cambia las plataformas de un espejo (añadir, quitar, cambiar la dirección) y reenvía sus ramas.
export interface EditMirror {
  execute(input: { mirror: string; targets: readonly TargetInput[] }): Promise<ManageResultView>;
}

// Cambia el nombre de un espejo: repositorio, estado, secretos, hooks y webhooks.
export interface RenameMirror {
  execute(input: { mirror: string; name: string }): Promise<ManageResultView>;
}

// Borra un espejo de Minigit. Los repositorios de las plataformas no se tocan; sus webhooks se quitan.
// confirm tiene que ser el nombre del espejo.
export interface DeleteMirror {
  execute(input: { mirror: string; confirm: string }): Promise<{ deleted: string; webhooks: OutcomeView[]; notes: string[] }>;
}

// Manda un aviso de prueba por los canales configurados (correo).
export interface TestNotifications {
  execute(): Promise<{ results: string[] }>;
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

// Una rama que necesita atención: pendiente, en divergencia o con commits sin replicar.
export interface AttentionView {
  readonly mirror: string;
  readonly branch: string;
  readonly status: SyncStatus;
  readonly outdated: boolean;
  readonly commit: string | null;
  // Plataformas donde falló (nombre visible).
  readonly failed: readonly string[];
  // Desde cuándo (el último intento), si se sabe.
  readonly since: string | null;
}

export interface RecentEventView extends SyncEventView {
  readonly mirror: string;
  readonly branch: string;
}

export interface OverviewView {
  readonly mirrors: number;
  readonly branches: { readonly in_sync: number; readonly pending: number; readonly diverged: number; readonly outdated: number };
  // Primero las divergencias, luego lo pendiente y lo sin replicar.
  readonly attention: readonly AttentionView[];
  // Los últimos movimientos de todas las ramas de todos los espejos, del más reciente al más antiguo.
  readonly recent: readonly RecentEventView[];
  readonly reconcile: ReconcileRunView | null;
  readonly connectors: { readonly total: number; readonly configured: number };
}

// Resumen de todo para el panel de la interfaz.
export interface GetOverview {
  execute(): Promise<OverviewView>;
}

// Al arrancar: deja en buen estado lo que una parada a mitad de una operación pudiera haber dejado.
export interface RecoverInterrupted {
  execute(): Promise<{ recovered: string[] }>;
}

export interface CommitView {
  readonly sha: string;
  readonly subject: string;
  readonly author: string;
  readonly date: string;
}

// Commits que desaparecerían de un sitio (Minigit o una plataforma) con una opción de resolución.
export interface LossView {
  // "minigit" o el identificador de la plataforma.
  readonly where: string;
  readonly label: string;
  readonly total: number;
  // Los más recientes (como mucho 50).
  readonly commits: readonly CommitView[];
}

export interface ResolutionOptionView {
  // "minigit" o la plataforma cuya versión se conserva.
  readonly keep: string;
  readonly label: string;
  readonly commit: string;
  // Vacío si no se pierde nada en ningún sitio.
  readonly losses: readonly LossView[];
}

export interface ResolutionPreviewView {
  readonly mirror: string;
  readonly branch: string;
  // Dónde está la rama ahora en Minigit y en cada plataforma (null: no existe allí).
  readonly heads: readonly { readonly where: string; readonly label: string; readonly commit: string | null }[];
  readonly options: readonly ResolutionOptionView[];
  // Se devuelve tal cual al resolver: si algo cambió desde esta vista, la resolución se rechaza.
  readonly confirm: string;
}

// Qué se perdería con cada forma de resolver una divergencia. Trae lo que haga falta de las plataformas,
// pero no cambia ninguna rama.
export interface PreviewResolution {
  execute(input: { mirror: string; branch: string }): Promise<ResolutionPreviewView>;
}

// Resuelve una divergencia quedándose con la versión de Minigit o con la de una plataforma: esa pasa a
// estar en Minigit y en todas las plataformas, aunque haya que sustituir historia. Exige el `confirm` de
// la vista previa: si algo cambió desde entonces, no hace nada.
export interface ResolveDivergence {
  execute(input: { mirror: string; branch: string; keep: string; confirm: string }): Promise<SyncResultView>;
}

export type RefKind = 'branch' | 'tag';

export interface RefDeletionPreviewView {
  readonly mirror: string;
  readonly kind: RefKind;
  readonly name: string;
  // Dónde existe y en qué commit (u objeto, en las etiquetas anotadas); null: no existe allí.
  readonly places: readonly { readonly where: string; readonly label: string; readonly commit: string | null }[];
  // Se devuelve tal cual al borrar: si algo cambió desde esta vista, no se borra nada.
  readonly confirm: string;
}

export interface RefDeletionView {
  readonly mirror: string;
  readonly kind: RefKind;
  readonly name: string;
  // Si se borró de Minigit: solo cuando se borró (o ya no estaba) en todas las plataformas.
  readonly deleted: boolean;
  // Por qué no se borró de Minigit, o null.
  readonly note: string | null;
  readonly outcomes: readonly OutcomeView[];
}

// Dónde está una rama o etiqueta antes de borrarla en todas partes. No cambia nada.
export interface PreviewRefDeletion {
  execute(input: { mirror: string; kind: RefKind; name: string }): Promise<RefDeletionPreviewView>;
}

// Borra una rama o etiqueta en todas las plataformas y en Minigit. Exige el `confirm` de la vista previa.
// En cada sitio se borra solo si sigue donde estaba; si alguna plataforma falla, Minigit la conserva (y se
// puede repetir). La rama por defecto no se puede borrar.
export interface DeleteRef {
  execute(input: { mirror: string; kind: RefKind; name: string; confirm: string }): Promise<RefDeletionView>;
}

export interface RefView {
  readonly name: string;
  readonly commit: string;
  readonly date: string;
  readonly subject: string;
  readonly author: string;
}

export interface RefsView {
  readonly defaultBranch: string | null;
  readonly branches: readonly RefView[];
  readonly tags: readonly RefView[];
}

export interface LogView {
  readonly ref: string;
  readonly commit: string;
  readonly path: string;
  readonly commits: readonly CommitView[];
  // Hay más commits después de estos (para pedir la página siguiente con skip).
  readonly more: boolean;
}

export interface ChangedFileView {
  readonly path: string;
  readonly oldPath: string | null;
  readonly status: 'A' | 'M' | 'D' | 'R' | 'C' | 'T';
  readonly additions: number | null;
  readonly deletions: number | null;
}

export interface CommitDetailView {
  readonly sha: string;
  readonly parents: readonly string[];
  readonly author: string;
  readonly email: string;
  readonly date: string;
  readonly committer: string;
  readonly committedAt: string;
  readonly message: string;
  readonly files: readonly ChangedFileView[];
  readonly patch: string;
  // Las diferencias eran demasiado grandes y se muestran cortadas.
  readonly truncated: boolean;
}

export interface FileView {
  readonly ref: string;
  readonly commit: string;
  readonly path: string;
  readonly size: number;
  readonly binary: boolean;
  readonly text: string | null;
  readonly truncated: boolean;
  readonly lfs: { readonly oid: string; readonly size: number; readonly present: boolean } | null;
}

export interface TreeView {
  readonly ref: string;
  readonly commit: string;
  readonly path: string;
  readonly entries: readonly { readonly name: string; readonly path: string; readonly type: 'tree' | 'blob' | 'symlink' | 'submodule'; readonly size: number | null }[];
  // El README de esa carpeta, si hay.
  readonly readme: FileView | null;
}

export interface RawFileView {
  readonly name: string;
  readonly size: number;
  readonly data: AsyncIterable<Uint8Array>;
}

// El contenido del repositorio de un espejo: ramas y etiquetas, historia, cambios de cada commit y archivos.
// `ref` es una rama, una etiqueta o un commit; sin ella, la rama por defecto.
export interface ExploreRepository {
  refs(input: { mirror: string }): Promise<RefsView>;
  log(input: { mirror: string; ref?: string | undefined; path?: string | undefined; skip?: number | undefined }): Promise<LogView>;
  commit(input: { mirror: string; sha: string }): Promise<CommitDetailView>;
  tree(input: { mirror: string; ref?: string | undefined; path?: string | undefined }): Promise<TreeView>;
  file(input: { mirror: string; ref?: string | undefined; path: string }): Promise<FileView>;
  raw(input: { mirror: string; ref?: string | undefined; path: string }): Promise<RawFileView>;
}

export interface AccountView {
  readonly platform: string;
  readonly label: string;
  // Tiene credenciales para git.
  readonly configured: boolean;
  // Puede usar la API de la plataforma (crear repositorios, listarlos, webhooks...).
  readonly automate: boolean;
  // La cuenta del token, si se pudo consultar.
  readonly account: { readonly login: string; readonly name: string } | null;
  // Por qué no se pudo consultar (token caducado, sin permisos...).
  readonly error: string | null;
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
  readonly repos: readonly { readonly remote: string; readonly fullName: string; readonly name: string; readonly private: boolean; readonly description?: string | undefined }[];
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
}

export interface ProjectsView {
  // Las cuentas con las que Minigit puede listar repositorios (una pestaña cada una).
  readonly accounts: readonly { readonly platform: string; readonly label: string; readonly login: string | null; readonly error: string | null }[];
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
  // Archiva o desarchiva un proyecto de Minigit (en todos sus servicios) o un repositorio de una cuenta.
  setArchived(input: { mirror?: string | undefined; platform?: string | undefined; remote?: string | undefined; archived: boolean }): Promise<{ outcomes: readonly OutcomeView[] }>;
  // Oculta o vuelve a mostrar repositorios en Inicio (solo en Minigit: no cambia nada en los servicios).
  setHidden(input: { remotes: readonly string[]; hidden: boolean }): Promise<void>;
}

export interface PlatformSettingsView {
  readonly platform: string;
  readonly label: string;
  readonly remote: string;
  readonly settings: {
    readonly name: string;
    readonly fullName: string;
    readonly private: boolean;
    readonly description: string;
    readonly archived: boolean;
    readonly defaultBranch: string | null;
    readonly webUrl: string;
    readonly remote: string;
  } | null;
  // Por qué no se pudieron leer (sin token, sin permiso...).
  readonly error: string | null;
}

export interface RepositorySettingsView {
  readonly mirror: string;
  // La rama por defecto en Minigit.
  readonly defaultBranch: string | null;
  readonly platforms: readonly PlatformSettingsView[];
}

// Lo que se quiere cambiar: solo los campos presentes.
export interface RepositorySettingsInput {
  readonly mirror: string;
  readonly name?: string | undefined;
  readonly private?: boolean | undefined;
  readonly description?: string | undefined;
  readonly archived?: boolean | undefined;
  readonly defaultBranch?: string | undefined;
}

// Ajustes del repositorio en todas las plataformas del espejo a la vez.
export interface RepositorySettings {
  get(input: { mirror: string }): Promise<RepositorySettingsView>;
  update(input: RepositorySettingsInput): Promise<{ outcomes: OutcomeView[]; settings: RepositorySettingsView }>;
}

export type PermissionView = 'read' | 'write' | 'admin';

export interface CollaboratorsView {
  readonly mirror: string;
  readonly platforms: readonly {
    readonly platform: string;
    readonly label: string;
    readonly members: readonly { readonly login: string; readonly name: string; readonly permission: PermissionView | null }[];
    readonly invitations: readonly { readonly id: string; readonly login: string; readonly permission: PermissionView | null }[];
    readonly error: string | null;
  }[];
}

// Las personas con acceso a los repositorios de un espejo, en cada plataforma.
export interface Collaborators {
  list(input: { mirror: string }): Promise<CollaboratorsView>;
  // Invita en varias plataformas a la vez, con el usuario de cada una.
  invite(input: { mirror: string; permission: string; people: readonly { platform: string; login: string }[] }): Promise<OutcomeView[]>;
  remove(input: { mirror: string; platform: string; login: string }): Promise<void>;
  cancelInvitation(input: { mirror: string; platform: string; id: string }): Promise<void>;
}

export interface IssueView {
  readonly number: number;
  readonly title: string;
  readonly author: string;
  readonly state: 'open' | 'closed';
  readonly comments: number;
  readonly labels: readonly string[];
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly webUrl: string;
}

export interface PullRequestView {
  readonly number: number;
  readonly title: string;
  readonly author: string;
  readonly state: 'open' | 'closed' | 'merged';
  readonly draft: boolean;
  readonly source: string;
  readonly target: string;
  readonly createdAt: string;
  readonly webUrl: string;
}

interface PerPlatform<T> {
  readonly platform: string;
  readonly label: string;
  readonly items: readonly T[];
  readonly error: string | null;
}

export interface IssuesView {
  readonly mirror: string;
  readonly state: 'open' | 'closed';
  readonly platforms: readonly PerPlatform<IssueView>[];
}

export interface PullRequestsView {
  readonly mirror: string;
  readonly state: 'open' | 'closed';
  readonly platforms: readonly PerPlatform<PullRequestView>[];
}

// Issues y pull requests de cada plataforma de un espejo (no se sincronizan entre plataformas).
export interface Issues {
  issues(input: { mirror: string; state: string }): Promise<IssuesView>;
  pullRequests(input: { mirror: string; state: string }): Promise<PullRequestsView>;
  create(input: { mirror: string; platform: string; title: string; body: string }): Promise<IssueView>;
  setState(input: { mirror: string; platform: string; number: number; state: string }): Promise<void>;
}

export interface ActivityItemView {
  readonly at: string;
  // mirror, ref, sync, people, issue, incident o replication (el historial de réplicas de las ramas).
  readonly kind: string;
  readonly mirror: string | null;
  readonly branch: string | null;
  readonly summary: string;
  readonly result: 'ok' | 'warn' | 'error';
  readonly details: readonly string[];
}

export interface ActivityView {
  readonly items: readonly ActivityItemView[];
  readonly more: boolean;
  // Para pedir la página siguiente (before).
  readonly next: string | null;
}

// Todo lo que ha pasado, del más reciente al más antiguo, con filtros por espejo y tipo.
export interface ListActivity {
  execute(input: { mirror?: string | undefined; kind?: string | undefined; before?: string | undefined; limit?: number | undefined }): Promise<ActivityView>;
}

export interface LocalProjectView {
  readonly path: string;
  readonly name: string;
  readonly branch: string | null;
  readonly userName: string;
  readonly userEmail: string;
  readonly remotes: readonly {
    readonly name: string;
    readonly url: string;
    // El espejo de Minigit al que apunta, si alguno.
    readonly mirror: string | null;
    // Las plataformas (cuentas) cuyo conector reconoce la dirección.
    readonly platforms: readonly { readonly platform: string; readonly label: string }[];
  }[];
  // El primer espejo de Minigit al que apunta alguno de sus remotos.
  readonly mirror: string | null;
  // Si no apunta a Minigit pero su repositorio de una plataforma ya está en un espejo: ese espejo.
  readonly suggestedMirror: string | null;
}

export interface ProjectStatusView {
  readonly path: string;
  readonly branch: string | null;
  readonly upstream: string | null;
  readonly ahead: number;
  readonly behind: number;
  readonly changes: readonly { readonly code: string; readonly file: string; readonly from: string | null }[];
  readonly incoming: readonly string[];
  readonly outgoing: readonly string[];
  readonly offline: boolean;
}

// Qué pasaría al conectar una carpeta a un proyecto de Minigit.
export interface FolderPreviewView {
  readonly path: string;
  readonly exists: boolean;
  readonly isRepo: boolean;
  readonly insideRepo: string | null;
  readonly files: number;
  readonly sample: readonly string[];
  readonly warnings: readonly string[];
  readonly branch: string | null;
  readonly remotes: readonly { readonly name: string; readonly url: string }[];
  // Por qué no se puede conectar (no existe, está dentro de otro proyecto, es la carpeta de todo el disco...), o null.
  readonly blocked: string | null;
}

export interface LocalProjectsView {
  readonly status: 'idle' | 'scanning' | 'done' | 'failed';
  readonly scanned: number;
  readonly found: number;
  readonly current: string;
  readonly startedAt: string | null;
  readonly finishedAt: string | null;
  readonly error: string | null;
  readonly roots: readonly string[];
  // Donde se propone clonar.
  readonly home: string;
  readonly projects: readonly LocalProjectView[];
}

// Los proyectos git de este ordenador (solo con Minigit en local).
export interface LocalProjects {
  get(): Promise<LocalProjectsView>;
  // Empieza a buscar en el disco (si no estaba ya buscando) y devuelve el estado.
  scan(): Promise<LocalProjectsView>;
  // Clona un espejo de Minigit en una carpeta del ordenador (su origin será Minigit).
  clone(input: { mirror: string; parent: string; folder: string }): Promise<LocalProjectView>;
  // Hace que un proyecto ya encontrado haga push a Minigit: "origin" pasa a ser Minigit (el anterior se
  // guarda como "plataforma"), o se añade un remoto "minigit".
  connect(input: { path: string; mirror: string; mode: string }): Promise<LocalProjectView>;
  // Estado de un proyecto encontrado: cambios sin guardar, commits por subir y por traer.
  status(input: { path: string }): Promise<ProjectStatusView>;
  // Descarta los cambios de un archivo, o de todos si no se indica.
  discard(input: { path: string; file?: string | undefined }): Promise<ProjectStatusView>;
  // Que git ignore esos archivos solo en este ordenador.
  ignore(input: { path: string; files: readonly string[] }): Promise<ProjectStatusView>;
  pull(input: { path: string }): Promise<ProjectStatusView>;
  // Guarda los cambios en un commit (con ese mensaje) y los sube a origin.
  publish(input: { path: string; message: string }): Promise<ProjectStatusView>;
  // La ventana del sistema para elegir una carpeta. supported: false si este sistema no la tiene (se escribe la ruta).
  pickFolder(input: { title: string }): Promise<{ path: string | null; supported: boolean }>;
  // Abre en el explorador la carpeta de un proyecto encontrado.
  openFolder(input: { path: string }): Promise<void>;
  previewFolder(input: { path: string }): Promise<FolderPreviewView>;
  // "Hazlo por mí": conecta una carpeta a un proyecto de Minigit. Si no usa git, la prepara con un primer commit
  // (message); su origin pasa a ser Minigit (el de antes queda como "plataforma") y se sube todo su contenido.
  linkFolder(input: { path: string; mirror: string; message?: string | undefined }): Promise<LocalProjectView>;
}

export interface IdentityView {
  readonly name: string;
  readonly email: string;
}

export interface SshKeyView {
  readonly alias: string;
  // Servidor (con puerto si no es el 22).
  readonly host: string;
  readonly keyFile: string;
  readonly publicKey: string | null;
  // Cómo se escribe la dirección de un repositorio con esta clave.
  readonly cloneExample: string;
}

export interface LocalIdentityView {
  readonly global: IdentityView;
  readonly folders: readonly (IdentityView & { readonly folder: string })[];
  readonly keys: readonly SshKeyView[];
  // Plataformas a las que se puede subir una clave (con su servidor, para proponerlo al crearla).
  readonly platforms: readonly { readonly platform: string; readonly label: string; readonly host: string; readonly canUpload: boolean }[];
}

export interface ProjectIdentityView {
  readonly path: string;
  // La propia del proyecto (campos vacíos: la hereda).
  readonly own: IdentityView;
  // La que usa git de verdad en esa carpeta.
  readonly effective: IdentityView;
}

// Con qué nombre y correo se hacen los commits, y con qué clave SSH se conecta a cada cuenta (solo con Minigit en local).
export interface LocalIdentity {
  get(): Promise<LocalIdentityView>;
  setGlobal(input: { name: string; email: string }): Promise<LocalIdentityView>;
  // Todo lo que haya dentro de esa carpeta usa esa identidad.
  setFolder(input: { folder: string; name: string; email: string }): Promise<LocalIdentityView>;
  removeFolder(input: { folder: string }): Promise<LocalIdentityView>;
  project(input: { path: string }): Promise<ProjectIdentityView>;
  // Campos vacíos: vuelve a heredar.
  setProject(input: { path: string; name: string; email: string }): Promise<ProjectIdentityView>;
  createKey(input: { alias: string; host: string; email: string }): Promise<LocalIdentityView>;
  // Sube la clave pública a la cuenta de esa plataforma.
  uploadKey(input: { alias: string; platform: string }): Promise<{ platform: string; label: string }>;
  testKey(input: { alias: string }): Promise<{ ok: boolean; message: string }>;
  // Quita el alias (los archivos de la clave se quedan en el disco).
  removeKey(input: { alias: string }): Promise<LocalIdentityView>;
}

export interface AccountSetupView {
  // Cómo se guardan las credenciales (null si aún no hay ninguna).
  readonly protection: string | null;
  // Un problema al leer las guardadas, o null.
  readonly problem: string | null;
  readonly families: readonly {
    readonly id: string;
    readonly label: string;
    readonly help: string;
    readonly defaultHost: string;
    readonly tokenPage: string;
    readonly tokenSteps: readonly string[];
    readonly fields: readonly { readonly key: string; readonly label: string; readonly kind: 'secret' | 'url' | 'text'; readonly required: boolean; readonly placeholder: string; readonly help: string }[];
  }[];
  readonly accounts: readonly {
    readonly family: string;
    readonly account: string | null;
    readonly connector: string;
    readonly values: Readonly<Record<string, string>>;
    readonly secretsSet: readonly string[];
  }[];
}

// Las cuentas de cada plataforma, configuradas desde la interfaz (solo en la app de escritorio).
export interface AccountSetup {
  get(): Promise<AccountSetupView>;
  // account "" es la principal. Los valores que no vienen se quedan; "" quita uno. Comprueba la cuenta al guardar.
  save(input: { family: string; account: string; values: Readonly<Record<string, unknown>> }): Promise<{ connector: string; check: { ok: boolean; message: string } }>;
  remove(input: { family: string; account: string }): Promise<AccountSetupView>;
  // Borra todas las credenciales guardadas (cuando no se pueden leer y hay que empezar de nuevo).
  reset(): Promise<AccountSetupView>;
}

export interface Minigit {
  readonly listConnectors: ListConnectors;
  readonly registerMirror: RegisterMirror;
  readonly listMirrors: ListMirrors;
  readonly getMirror: GetMirror;
  readonly pushChange: PushChange;
  readonly retryPending: RetryPending;
  readonly getOverview: GetOverview;
  readonly explore: ExploreRepository;
  readonly listAccounts: ListAccounts;
  readonly listPlatformRepositories: ListPlatformRepositories;
  readonly adoptRepository: AdoptRepository;
  readonly adoptBatch: AdoptBatch;
  readonly projects: Projects;
  readonly repositorySettings: RepositorySettings;
  readonly collaborators: Collaborators;
  readonly issues: Issues;
  readonly listActivity: ListActivity;
  readonly localProjects: LocalProjects;
  readonly localIdentity: LocalIdentity;
  readonly accountSetup: AccountSetup;
  readonly previewResolution: PreviewResolution;
  readonly resolveDivergence: ResolveDivergence;
  readonly previewRefDeletion: PreviewRefDeletion;
  readonly deleteRef: DeleteRef;
  readonly migrateMirror: MigrateMirror;
  readonly pushTags: PushTags;
  readonly recoverInterrupted: RecoverInterrupted;
  readonly syncMirror: SyncMirror;
  readonly receiveWebhook: ReceiveWebhook;
  readonly getWebhooks: GetWebhooks;
  readonly createMirror: CreateMirror;
  readonly configureWebhooks: ConfigureWebhooks;
  readonly editMirror: EditMirror;
  readonly renameMirror: RenameMirror;
  readonly deleteMirror: DeleteMirror;
  readonly testNotifications: TestNotifications;
  readonly reconcile: Reconcile;
}
