export interface RepositoryRequest {
  // Cuenta u organización donde crearlo; null: la del token.
  readonly owner: string | null;
  readonly name: string;
  readonly private: boolean;
  readonly description: string;
}

export interface CreatedRepository {
  // Dirección del repositorio para git (HTTPS).
  readonly remote: string;
  // false: ya existía y se usa tal cual.
  readonly created: boolean;
}

// Un repositorio de la cuenta, tal como lo da la API de la plataforma.
export interface RemoteRepository {
  // Ruta completa (propietario/nombre, con subgrupos si los hay).
  readonly fullName: string;
  readonly name: string;
  readonly owner: string;
  readonly private: boolean;
  readonly description: string;
  // Dirección HTTPS para git.
  readonly remote: string;
  readonly webUrl: string;
  readonly updatedAt: string;
  readonly defaultBranch: string | null;
  readonly archived: boolean;
}

// Ajustes de un repositorio en su plataforma.
export interface RepositorySettings {
  readonly name: string;
  readonly fullName: string;
  readonly private: boolean;
  readonly description: string;
  readonly archived: boolean;
  readonly defaultBranch: string | null;
  readonly webUrl: string;
  // Dirección HTTPS para git (cambia si se renombra).
  readonly remote: string;
}

// Lo que se cambia: solo los campos presentes.
export interface RepositoryPatch {
  readonly name?: string;
  readonly private?: boolean;
  readonly description?: string;
  readonly archived?: boolean;
  readonly defaultBranch?: string;
}

// Nivel de acceso común a todas las plataformas: leer, escribir (push) o administrar.
export type Permission = 'read' | 'write' | 'admin';

export interface Collaborator {
  readonly login: string;
  readonly name: string;
  // null si la plataforma no lo dice en el listado.
  readonly permission: Permission | null;
}

export interface Invitation {
  readonly id: string;
  readonly login: string;
  readonly permission: Permission | null;
}

export interface IssueSummary {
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

export interface PullRequestSummary {
  readonly number: number;
  readonly title: string;
  readonly author: string;
  readonly state: 'open' | 'closed' | 'merged';
  readonly draft: boolean;
  // Rama de origen y de destino.
  readonly source: string;
  readonly target: string;
  readonly createdAt: string;
  readonly webUrl: string;
}

// Un permiso que le falta al token. feature: la única función que lo necesita (null: lo necesita todo).
export interface MissingPermission {
  readonly name: string;
  readonly why: string;
  readonly feature: 'delete' | null;
}

export interface TokenPermissions {
  readonly missing: readonly MissingPermission[];
  // Cómo se arregla, con los pasos de la web del servicio (vacío si no falta nada).
  readonly howToFix: string;
}

export interface AccountInfo {
  readonly login: string;
  readonly name: string;
}

// Operaciones con la API de cada plataforma, a través de su conector. Lanzan un error con un mensaje claro
// si la plataforma lo rechaza (por ejemplo, el token no tiene permiso).
export interface PlatformApi {
  // Si el conector de la plataforma puede usar su API (tiene credenciales).
  canAutomate(platform: string): boolean;
  // La cuenta del token.
  account(platform: string): Promise<AccountInfo>;
  // Qué permisos le faltan al token; null si el servicio no deja saberlo (por ejemplo, un token de grano fino).
  tokenPermissions(platform: string): Promise<TokenPermissions | null>;
  // Los repositorios a los que tiene acceso la cuenta (los más recientes primero, como mucho `limit`).
  listRepositories(platform: string, limit: number): Promise<RemoteRepository[]>;
  repositorySettings(platform: string, remote: string): Promise<RepositorySettings>;
  // Cambia los ajustes y devuelve cómo quedan.
  updateRepository(platform: string, remote: string, patch: RepositoryPatch): Promise<RepositorySettings>;
  // Borra el repositorio en la plataforma. missing: ya no estaba.
  deleteRepository(platform: string, remote: string): Promise<'deleted' | 'missing'>;
  // Las personas con acceso directo y las invitaciones pendientes (si la plataforma las usa).
  collaborators(platform: string, remote: string): Promise<{ members: Collaborator[]; invitations: Invitation[] }>;
  // Da acceso a una persona: 'added' si ya lo tiene, 'invited' si tiene que aceptar una invitación.
  addCollaborator(platform: string, remote: string, login: string, permission: Permission): Promise<'added' | 'invited'>;
  removeCollaborator(platform: string, remote: string, login: string): Promise<void>;
  cancelInvitation(platform: string, remote: string, id: string): Promise<void>;
  // Issues (sin pull requests) abiertas o cerradas, las más recientes primero.
  issues(platform: string, remote: string, state: 'open' | 'closed', limit: number): Promise<IssueSummary[]>;
  createIssue(platform: string, remote: string, issue: { title: string; body: string }): Promise<IssueSummary>;
  setIssueState(platform: string, remote: string, number: number, state: 'open' | 'closed'): Promise<void>;
  // Pull requests (o como las llame la plataforma) abiertas o cerradas (las cerradas incluyen las fusionadas).
  pullRequests(platform: string, remote: string, state: 'open' | 'closed', limit: number): Promise<PullRequestSummary[]>;
  // Crea el repositorio; si ya existe, devuelve el existente.
  createRepository(platform: string, request: RepositoryRequest): Promise<CreatedRepository>;
}
