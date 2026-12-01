// Los proyectos git que hay en este ordenador. Solo existe con Minigit en local.

export interface LocalProject {
  readonly path: string;
  readonly name: string;
  readonly remotes: readonly { readonly name: string; readonly url: string }[];
  // Rama actual (null si está en un commit suelto o no hay commits).
  readonly branch: string | null;
  // Identidad de git con la que se hacen los commits en esa carpeta.
  readonly userName: string;
  readonly userEmail: string;
}

export interface ScanProgress {
  readonly scanned: number;
  readonly found: number;
  readonly current: string;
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
  clone(url: string, parent: string, folder: string): Promise<string>;
  // Cambia la dirección de un remoto, o lo crea si no existe.
  setRemote(dir: string, name: string, url: string): Promise<void>;
  renameRemote(dir: string, from: string, to: string): Promise<void>;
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
