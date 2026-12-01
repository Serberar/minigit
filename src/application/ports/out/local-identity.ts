// Identidades de git de este ordenador. Solo existe con Minigit en local.

export interface GitIdentity {
  readonly name: string;
  readonly email: string;
}

export interface LocalIdentityStore {
  // Identidad global de git (campos vacíos si no hay).
  globalIdentity(): Promise<GitIdentity>;
  setGlobalIdentity(identity: GitIdentity): Promise<void>;
}
