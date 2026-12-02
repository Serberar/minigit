// Los proyectos git que hay en este ordenador. Solo existe con Minigit en local.

export interface LocalProject {
  readonly path: string;
  readonly name: string;
  readonly remotes: readonly { readonly name: string; readonly url: string }[];
  // Rama actual (null si está en un commit suelto o no hay commits).
  readonly branch: string | null;
}

export interface ScanProgress {
  readonly scanned: number;
  readonly found: number;
  readonly current: string;
}

export interface FileChange {
  // Código de git status (por ejemplo "M", "A", "D", "R", "??" para los nuevos sin seguir).
  readonly code: string;
  readonly file: string;
  // En los renombrados, el nombre anterior.
  readonly from: string | null;
}

export interface ProjectStatus {
  readonly branch: string | null;
  // Rama remota a la que sigue (por ejemplo origin/main), o null.
  readonly upstream: string | null;
  // Commits guardados que no están en el remoto, y del remoto que no están aquí.
  readonly ahead: number;
  readonly behind: number;
  readonly changes: readonly FileChange[];
  readonly incoming: readonly string[];
  readonly outgoing: readonly string[];
  // Los últimos commits de la rama (el más nuevo primero); pushed: ya está en la rama remota.
  readonly recent: readonly { readonly sha: string; readonly subject: string; readonly author: string; readonly date: string; readonly pushed: boolean }[];
  // Hay una unión de ramas a medias (con choques por resolver).
  readonly merging: boolean;
  // Durante una unión: los archivos que aún tienen marcas de choque (<<<<<<< ... >>>>>>>) sin resolver.
  readonly conflicts: readonly string[];
  // No se pudo consultar el remoto (sin red...): el estado es el último conocido.
  readonly offline: boolean;
}

export interface BranchInfo {
  readonly name: string;
  readonly current: boolean;
  // Rama remota a la que sigue (origin/x), o null.
  readonly upstream: string | null;
  // Solo está en el remoto: no está bajada a este ordenador.
  readonly remoteOnly: boolean;
  // Commits que solo tiene esta rama (se perderían al borrarla).
  readonly unique: number;
}

export interface BranchList {
  readonly current: string | null;
  // La rama principal (la que el remoto marca como tal, o main / master).
  readonly main: string;
  readonly branches: readonly BranchInfo[];
}

// Lo que ha cambiado en un archivo (diferencias de git), acotado.
export interface FileDiff {
  readonly text: string;
  readonly binary: boolean;
  readonly truncated: boolean;
}

// Qué pasaría al conectar una carpeta a Minigit.
export interface FolderPreview {
  readonly exists: boolean;
  // Es la carpeta principal de un proyecto git.
  readonly isRepo: boolean;
  // Está dentro de otro proyecto git (su carpeta principal), o null.
  readonly insideRepo: string | null;
  // Sin git: archivos que se guardarían en el primer commit (sin los que ignore su .gitignore). Con git: cambios sin guardar.
  readonly files: number;
  readonly sample: readonly string[];
  // Cosas a revisar antes: node_modules sin .gitignore, archivos que suelen llevar contraseñas...
  readonly warnings: readonly string[];
  readonly branch: string | null;
  readonly remotes: readonly { readonly name: string; readonly url: string }[];
}

export interface LocalWorkspace {
  // Carpetas donde se busca por defecto (los discos, o la carpeta del usuario).
  defaultRoots(): readonly string[];
  // Carpetas con un repositorio git dentro de esas raíces, sin entrar en las que nunca tienen proyectos.
  scan(roots: readonly string[], maxDepth: number, onProgress?: (p: ScanProgress) => void): Promise<string[]>;
  inspect(dir: string): Promise<LocalProject | null>;
  // Carpeta del usuario (donde se propone clonar).
  homeDir(): string;
  // Clona `url` en la carpeta `folder` dentro de `parent` (una ruta absoluta que existe; `folder` no debe
  // existir). Devuelve la ruta del clon. Lanza un error con el motivo si no se puede.
  // authHeader: para descargar de un servicio un repositorio privado; solo vale para esa descarga (no se guarda
  // en la carpeta).
  clone(url: string, parent: string, folder: string, authHeader?: string | null): Promise<string>;
  // Cambia la dirección de un remoto, o lo crea si no existe.
  setRemote(dir: string, name: string, url: string): Promise<void>;
  renameRemote(dir: string, from: string, to: string): Promise<void>;
  // Estado frente a su remoto (antes trae lo nuevo de origin, si se puede).
  status(dir: string, fetch: boolean): Promise<ProjectStatus>;
  // Devuelve un archivo cambiado a como estaba en el último commit (o lo borra si es nuevo). Solo archivos que
  // aparezcan entre los cambios.
  discardFile(dir: string, file: string): Promise<void>;
  // Las diferencias de un archivo con cambios frente al último commit (un archivo nuevo, entero). Solo archivos que
  // aparezcan entre los cambios.
  diffFile(dir: string, file: string): Promise<FileDiff>;
  discardAll(dir: string): Promise<void>;
  // Git los ignora solo en este ordenador (.git/info/exclude), sin cambiar el repositorio.
  ignoreLocally(dir: string, files: readonly string[]): Promise<void>;
  // Trae lo nuevo (rebase, guardando y recuperando los cambios sin guardar). Si choca, lo deja como estaba.
  pull(dir: string): Promise<void>;
  // Guarda los cambios en un commit (si hay) y los sube; si alguien subió antes, trae lo suyo y reintenta.
  commitAndPush(dir: string, message: string): Promise<void>;
  branches(dir: string): Promise<BranchList>;
  // Cambia de rama; con cambios sin guardar, solo si carry (y sin perder nada).
  switchBranch(dir: string, branch: string, carry: boolean): Promise<void>;
  // Crea una rama (desde from, o desde la actual) y se cambia a ella.
  createBranch(dir: string, name: string, from: string | null): Promise<void>;
  // Lo que se añadiría a into al juntar branch.
  mergePreview(dir: string, branch: string, into: string): Promise<{ commits: string[]; offline: boolean }>;
  // Junta branch en into. Si chocan: los archivos, y o lo deja como estaba o deja los choques (keepConflicts).
  merge(dir: string, branch: string, into: string, keepConflicts: boolean): Promise<{ conflicts: string[] }>;
  abortMerge(dir: string): Promise<void>;
  // Borra una rama de este ordenador (con commits únicos, solo con force).
  deleteBranch(dir: string, name: string, force: boolean): Promise<void>;
  // La ventana del sistema para elegir una carpeta: la ruta elegida, o null si se cancela. Lanza un error si este
  // sistema no tiene esa ventana (entonces la ruta se escribe a mano).
  pickFolder(title: string): Promise<string | null>;
  // Abre la carpeta en el explorador de archivos.
  openFolder(dir: string): Promise<void>;
  previewFolder(dir: string): Promise<FolderPreview>;
  // Prepara una carpeta sin git: git init (rama main) y un primer commit con todo lo que no ignore su .gitignore.
  initWithCommit(dir: string, message: string): Promise<void>;
  // Sube todas las ramas y etiquetas a ese remoto; la rama actual queda siguiéndolo.
  pushAll(dir: string, remote: string): Promise<void>;
}
