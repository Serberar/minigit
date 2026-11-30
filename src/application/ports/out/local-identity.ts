// Identidades de git y claves SSH de este ordenador. Solo existe con Minigit en local.

export interface GitIdentity {
  readonly name: string;
  readonly email: string;
}

// Identidad que git usa en todo lo que hay dentro de una carpeta (includeIf gitdir).
export interface FolderIdentity extends GitIdentity {
  readonly folder: string;
}

// Una clave SSH que gestiona Minigit: un alias (Host) en ~/.ssh/config que apunta a un servidor con su clave.
export interface SshKey {
  readonly alias: string;
  readonly host: string;
  readonly keyFile: string;
  // null si el archivo .pub ya no está.
  readonly publicKey: string | null;
}

export interface SshTest {
  readonly ok: boolean;
  // Lo que respondió el servidor (o por qué no se pudo conectar).
  readonly message: string;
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
  sshKeys(): Promise<SshKey[]>;
  // Crea una clave ed25519 nueva y su alias. Lanza un error si el alias o el archivo ya existen.
  createSshKey(alias: string, host: string, comment: string): Promise<SshKey>;
  // Quita el alias de ~/.ssh/config; los archivos de la clave se quedan.
  removeSshKey(alias: string): Promise<void>;
  testSshKey(alias: string): Promise<SshTest>;
}
