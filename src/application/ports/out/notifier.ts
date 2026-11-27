import type { Platform } from '../../../domain/platform.ts';
import type { SyncStatus } from '../../../domain/sync-record.ts';
import type { BranchName, CommitSha, MirrorName } from '../../../domain/values.ts';

export interface SyncIssue {
  readonly mirror: MirrorName;
  readonly branch: BranchName;
  readonly status: Exclude<SyncStatus, 'in_sync' | 'new'>;
  readonly commit: CommitSha;
  readonly base: CommitSha | null;
  readonly failed: readonly { readonly platform: Platform; readonly label: string }[];
}

// Avisa al usuario cuando un cambio no se ha podido replicar en todas las plataformas.
export interface Notifier {
  syncIssue(issue: SyncIssue): Promise<void>;
}
