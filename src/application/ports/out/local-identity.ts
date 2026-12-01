// Identidades de git de este ordenador. Solo existe con Minigit en local.

export interface GitIdentity {
  readonly name: string;
  readonly email: string;
}

// Identidad que git usa en todo lo que hay dentro de una carpeta (includeIf gitdir).
export interface FolderIdentity extends GitIdentity {
  readonly folder: string;
}

export interface LocalIdentityStore {
  // Identidad global de git (campos vacíos si no hay).
  globalIdentity(): Promise<GitIdentity>;
  setGlobalIdentity(identity: GitIdentity): Promise<void>;
  // Solo las reglas por carpeta que ha creado Minigit.
  folderIdentities(): Promise<FolderIdentity[]>;
  // La carpeta debe existir. Si ya tenía una regla, se cambia.
  setFolderIdentity(folder: string, identity: GitIdentity): Promise<void>;
  removeFolderIdentity(folder: string): Promise<void>;
  // La identidad propia de un proyecto (su .git/config); campos vacíos: hereda la de la carpeta o la global.
  projectIdentity(dir: string): Promise<GitIdentity>;
  // Campos vacíos: se quitan y vuelve a heredar.
  setProjectIdentity(dir: string, identity: GitIdentity): Promise<void>;
}
