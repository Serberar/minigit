import type { OutcomeView } from './mirrors.ts';

// Lo de cada repositorio en sus plataformas: ajustes, personas con acceso, issues y pull requests.

export interface PlatformSettingsView {
  readonly platform: string;
  readonly label: string;
  readonly remote: string;
  readonly settings: {
    readonly name: string;
    readonly fullName: string;
    readonly private: boolean;
    readonly description: string;
    readonly archived: boolean;
    readonly defaultBranch: string | null;
    readonly webUrl: string;
    readonly remote: string;
  } | null;
  // Por qué no se pudieron leer (sin token, sin permiso...).
  readonly error: string | null;
}

export interface RepositorySettingsView {
  readonly mirror: string;
  // La rama por defecto en Minigit.
  readonly defaultBranch: string | null;
  readonly platforms: readonly PlatformSettingsView[];
}

// Lo que se quiere cambiar: solo los campos presentes.
export interface RepositorySettingsInput {
  readonly mirror: string;
  readonly name?: string | undefined;
  readonly private?: boolean | undefined;
  readonly description?: string | undefined;
  readonly archived?: boolean | undefined;
  readonly defaultBranch?: string | undefined;
}

// Ajustes del repositorio en todas las plataformas del espejo a la vez.
export interface RepositorySettings {
  get(input: { mirror: string }): Promise<RepositorySettingsView>;
  update(input: RepositorySettingsInput): Promise<{ outcomes: OutcomeView[]; settings: RepositorySettingsView }>;
}

export type PermissionView = 'read' | 'write' | 'admin';

export interface CollaboratorsView {
  readonly mirror: string;
  readonly platforms: readonly {
    readonly platform: string;
    readonly label: string;
    readonly members: readonly { readonly login: string; readonly name: string; readonly permission: PermissionView | null }[];
    readonly invitations: readonly { readonly id: string; readonly login: string; readonly permission: PermissionView | null }[];
    readonly error: string | null;
  }[];
}

// Las personas con acceso a los repositorios de un espejo, en cada plataforma.
export interface Collaborators {
  list(input: { mirror: string }): Promise<CollaboratorsView>;
  // Invita en varias plataformas a la vez, con el usuario de cada una.
  invite(input: { mirror: string; permission: string; people: readonly { platform: string; login: string }[] }): Promise<OutcomeView[]>;
  remove(input: { mirror: string; platform: string; login: string }): Promise<void>;
  cancelInvitation(input: { mirror: string; platform: string; id: string }): Promise<void>;
}

export interface IssueView {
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

export interface PullRequestView {
  readonly number: number;
  readonly title: string;
  readonly author: string;
  readonly state: 'open' | 'closed' | 'merged';
  readonly draft: boolean;
  readonly source: string;
  readonly target: string;
  readonly createdAt: string;
  readonly webUrl: string;
}

interface PerPlatform<T> {
  readonly platform: string;
  readonly label: string;
  readonly items: readonly T[];
  readonly error: string | null;
}

export interface IssuesView {
  readonly mirror: string;
  readonly state: 'open' | 'closed';
  readonly platforms: readonly PerPlatform<IssueView>[];
}

export interface PullRequestsView {
  readonly mirror: string;
  readonly state: 'open' | 'closed';
  readonly platforms: readonly PerPlatform<PullRequestView>[];
}

// Issues y pull requests de cada plataforma de un espejo (no se sincronizan entre plataformas).
export interface Issues {
  issues(input: { mirror: string; state: string }): Promise<IssuesView>;
  pullRequests(input: { mirror: string; state: string }): Promise<PullRequestsView>;
  create(input: { mirror: string; platform: string; title: string; body: string }): Promise<IssueView>;
  setState(input: { mirror: string; platform: string; number: number; state: string }): Promise<void>;
}
