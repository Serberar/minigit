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
}
