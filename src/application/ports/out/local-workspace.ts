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
  // No se pudo consultar el remoto (sin red...): el estado es el último conocido.
  readonly offline: boolean;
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
  // Estado frente a su remoto (antes trae lo nuevo de origin, si se puede).
  status(dir: string, fetch: boolean): Promise<ProjectStatus>;
  // Devuelve un archivo cambiado a como estaba en el último commit (o lo borra si es nuevo). Solo archivos que
  // aparezcan entre los cambios.
  discardFile(dir: string, file: string): Promise<void>;
  discardAll(dir: string): Promise<void>;
  // Git los ignora solo en este ordenador (.git/info/exclude), sin cambiar el repositorio.
  ignoreLocally(dir: string, files: readonly string[]): Promise<void>;
  // Trae lo nuevo (rebase, guardando y recuperando los cambios sin guardar). Si choca, lo deja como estaba.
  pull(dir: string): Promise<void>;
  // Guarda los cambios en un commit (si hay) y los sube; si alguien subió antes, trae lo suyo y reintenta.
  commitAndPush(dir: string, message: string): Promise<void>;
}
