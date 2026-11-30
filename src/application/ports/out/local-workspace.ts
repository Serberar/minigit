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
}
