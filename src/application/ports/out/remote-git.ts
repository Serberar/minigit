import type { Platform } from '../../../domain/platform.ts';
import type { PushOutcome } from '../../../domain/sync-record.ts';
import type { BranchName, CommitSha, MirrorName, RemoteUrl } from '../../../domain/values.ts';

export interface RemoteTarget {
  readonly mirror: MirrorName;
  readonly platform: Platform;
  readonly remote: RemoteUrl;
}

export interface PushRequest extends RemoteTarget {
  readonly branch: BranchName;
  readonly commit: CommitSha;
}

// Operaciones git entre el repositorio local de un espejo y una plataforma. Nunca fuerza nada en la plataforma.
// No debe lanzar: cualquier problema se devuelve como resultado `failed` o `rejected`.
export interface RemoteGit {
  // Envía un commit a una rama.
  push(request: PushRequest): Promise<PushOutcome>;
  // Envía todas las etiquetas del repositorio local.
  pushTags(target: RemoteTarget): Promise<PushOutcome>;
  // Trae todas las ramas y etiquetas de la plataforma al repositorio local.
  fetchAll(target: RemoteTarget): Promise<PushOutcome>;
}
