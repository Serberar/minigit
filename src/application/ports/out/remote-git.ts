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
  // Solo al resolver una divergencia confirmada: sustituye la rama aunque no sea un avance, pero solo si en
  // la plataforma sigue en este commit (null: si no existe). Si alguien la cambió, se rechaza.
  readonly lease?: CommitSha | null;
}

export interface FetchedBranch {
  readonly outcome: PushOutcome;
  // Commit en el que está la rama en la plataforma; null si no existe allí o no se pudo traer.
  readonly commit: CommitSha | null;
}

// Operaciones git entre el repositorio local de un espejo y una plataforma. Nunca fuerza nada en la plataforma,
// salvo un push con `lease` (resolución confirmada de una divergencia), y aun así solo si nadie la cambió.
// No debe lanzar: cualquier problema se devuelve como resultado `failed` o `rejected`.
export interface RemoteGit {
  // Envía un commit a una rama.
  push(request: PushRequest): Promise<PushOutcome>;
  // Envía todas las etiquetas del repositorio local.
  pushTags(target: RemoteTarget): Promise<PushOutcome>;
  // Trae todas las ramas y etiquetas de la plataforma al repositorio local.
  fetchAll(target: RemoteTarget): Promise<PushOutcome>;
  // Trae una rama de la plataforma a una zona aparte del repositorio local (no toca las ramas de Minigit).
  fetchBranch(target: RemoteTarget, branch: BranchName): Promise<FetchedBranch>;
  // Trae las etiquetas nuevas de la plataforma, sin cambiar ninguna que Minigit ya tenga.
  fetchTags(target: RemoteTarget): Promise<PushOutcome>;
  // Etiquetas de la plataforma y el objeto al que apunta cada una (sin seguir las anotadas), sin traer nada.
  listRemoteTags(target: RemoteTarget): Promise<{ readonly outcome: PushOutcome; readonly tags: ReadonlyMap<string, string> }>;
  // Borra una rama o etiqueta (`ref` completo: refs/heads/... o refs/tags/...) solo si sigue en `expected`.
  deleteRemoteRef(target: RemoteTarget, ref: string, expected: string): Promise<PushOutcome>;
  // Ramas de la plataforma y su commit, sin traer nada (consulta ligera).
  listRemoteBranches(target: RemoteTarget): Promise<{ readonly outcome: PushOutcome; readonly branches: ReadonlyMap<string, string> }>;
}
