// Este ordenador (solo con Minigit en local): sus proyectos, carpetas, descargas y tu firma de git.

export interface LocalProjectView {
  readonly path: string;
  readonly name: string;
  readonly branch: string | null;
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
  readonly recent: readonly { readonly sha: string; readonly subject: string; readonly author: string; readonly date: string; readonly pushed: boolean }[];
  readonly merging: boolean;
  readonly conflicts: readonly string[];
  readonly offline: boolean;
}

export interface BranchesView {
  readonly current: string | null;
  readonly main: string;
  readonly branches: readonly { readonly name: string; readonly current: boolean; readonly upstream: string | null; readonly remoteOnly: boolean; readonly unique: number }[];
}

export interface MergePreviewView {
  readonly branch: string;
  readonly into: string;
  readonly commits: readonly string[];
  readonly offline: boolean;
}

export interface FileDiffView {
  readonly file: string;
  readonly text: string;
  readonly binary: boolean;
  readonly truncated: boolean;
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
  // La carpeta de trabajo (donde se descarga), o null si aún no se ha elegido.
  readonly workFolder: string | null;
  readonly projects: readonly LocalProjectView[];
}

// Los proyectos git de este ordenador (solo con Minigit en local).
export interface LocalProjects {
  // waitMs: si está buscando, espera a que acabe (como mucho ese tiempo, hasta 10 s) antes de responder. Así la
  // interfaz sigue el progreso preguntando sin pausas, sin depender de temporizadores del navegador.
  get(input?: { waitMs?: number }): Promise<LocalProjectsView>;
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
  // Ramas: verlas, cambiar, crear, juntar una en la principal (con vista previa) y borrar.
  branches(input: { path: string }): Promise<BranchesView>;
  switchBranch(input: { path: string; branch: string; carry: boolean }): Promise<ProjectStatusView>;
  createBranch(input: { path: string; name: string; from?: string | undefined }): Promise<ProjectStatusView>;
  mergePreview(input: { path: string; branch: string }): Promise<MergePreviewView>;
  // Si chocan: conflicts con los archivos; con keepConflicts quedan para resolverlos, si no, todo como estaba.
  merge(input: { path: string; branch: string; keepConflicts: boolean }): Promise<{ conflicts: readonly string[]; status: ProjectStatusView }>;
  abortMerge(input: { path: string }): Promise<ProjectStatusView>;
  deleteBranch(input: { path: string; name: string; force: boolean }): Promise<BranchesView>;
  // Qué ha cambiado en un archivo con cambios.
  diff(input: { path: string; file: string }): Promise<FileDiffView>;
  // Que git ignore esos archivos solo en este ordenador.
  ignore(input: { path: string; files: readonly string[] }): Promise<ProjectStatusView>;
  pull(input: { path: string }): Promise<ProjectStatusView>;
  // Guarda los cambios en un commit (con ese mensaje) y los sube a origin.
  publish(input: { path: string; message: string }): Promise<ProjectStatusView>;
  // La carpeta de trabajo: ahí se descargan los proyectos y ahí se buscan (si no hay MINIGIT_LOCAL_ROOTS).
  workFolder(): Promise<{ path: string | null; home: string }>;
  setWorkFolder(input: { path: string }): Promise<{ path: string | null; home: string }>;
  // Descarga en la carpeta de trabajo un proyecto de Minigit o un repositorio de una cuenta (directo del servicio).
  download(input: { mirror?: string | undefined; platform?: string | undefined; remote?: string | undefined; name?: string | undefined }): Promise<LocalProjectView>;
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

// Con qué nombre y correo firma git tus commits en este equipo (su identidad global; solo con Minigit en local).
export interface LocalIdentity {
  get(): Promise<IdentityView>;
  set(input: { name: string; email: string }): Promise<IdentityView>;
}
