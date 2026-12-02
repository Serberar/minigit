// Contrato de entrada de Minigit. Los adaptadores de entrada (HTTP, CLI...) solo conocen este contrato.
// Reciben y devuelven datos planos, nunca entidades del dominio. Las plataformas son identificadores
// de conector: el contrato no sabe cuáles existen. Cada área está en su archivo; este los reúne.

import type { CreateMirror, DeleteMirror, EditMirror, GetMirror, ListConnectors, ListMirrors, MigrateMirror, PushChange, PushTags, Reconcile, RecoverInterrupted, RegisterMirror, RenameMirror, RetryPending, SyncMirror } from './mirrors.ts';
import type { DeleteRef, PreviewRefDeletion, PreviewResolution, ResolveDivergence } from './history.ts';
import type { ExploreRepository } from './explore.ts';
import type { AdoptBatch, AdoptRepository, ListAccounts, ListPlatformRepositories } from './accounts.ts';
import type { DeleteEverywhere, Projects } from './projects.ts';
import type { Collaborators, Issues, RepositorySettings } from './repository.ts';
import type { ListActivity } from './activity.ts';
import type { LocalIdentity, LocalProjects } from './local.ts';
import type { AccountSetup } from './account-setup.ts';

export type { PushResult, SyncEventKind, SyncStatus } from '../../../domain/sync-record.ts';
export type * from './mirrors.ts';
export type * from './history.ts';
export type * from './explore.ts';
export type * from './accounts.ts';
export type * from './projects.ts';
export type * from './repository.ts';
export type * from './activity.ts';
export type * from './local.ts';
export type * from './account-setup.ts';

export interface Minigit {
  readonly listConnectors: ListConnectors;
  readonly registerMirror: RegisterMirror;
  readonly listMirrors: ListMirrors;
  readonly getMirror: GetMirror;
  readonly pushChange: PushChange;
  readonly retryPending: RetryPending;
  readonly explore: ExploreRepository;
  readonly listAccounts: ListAccounts;
  readonly listPlatformRepositories: ListPlatformRepositories;
  readonly adoptRepository: AdoptRepository;
  readonly adoptBatch: AdoptBatch;
  readonly projects: Projects;
  readonly deleteEverywhere: DeleteEverywhere;
  readonly repositorySettings: RepositorySettings;
  readonly collaborators: Collaborators;
  readonly issues: Issues;
  readonly listActivity: ListActivity;
  readonly localProjects: LocalProjects;
  readonly localIdentity: LocalIdentity;
  readonly accountSetup: AccountSetup;
  readonly previewResolution: PreviewResolution;
  readonly resolveDivergence: ResolveDivergence;
  readonly previewRefDeletion: PreviewRefDeletion;
  readonly deleteRef: DeleteRef;
  readonly migrateMirror: MigrateMirror;
  readonly pushTags: PushTags;
  readonly recoverInterrupted: RecoverInterrupted;
  readonly syncMirror: SyncMirror;
  readonly createMirror: CreateMirror;
  readonly editMirror: EditMirror;
  readonly renameMirror: RenameMirror;
  readonly deleteMirror: DeleteMirror;
  readonly reconcile: Reconcile;
}
