import type { BranchName, CommitSha, MirrorName, TagName } from '../../../domain/values.ts';

export interface CommitSummary {
  readonly sha: CommitSha;
  readonly subject: string;
  readonly author: string;
  // ISO 8601.
  readonly date: string;
}

export interface LocalBranch {
  readonly branch: BranchName;
  readonly commit: CommitSha;
}

// Repositorios locales de Minigit, a los que el usuario hace push.
export interface LocalRepositories {
  // Crea el repositorio y lo prepara para avisar a Minigit de cada push. Sobre uno que ya existe, lo repara
  // sin tocar su contenido (vuelve a escribir su configuración y sus hooks).
  provision(name: MirrorName): Promise<void>;
  // Dirección que el usuario usa como remoto de git.
  pushUrl(name: MirrorName): string;
  // Ramas del repositorio local y el commit al que apunta cada una.
  listBranches(name: MirrorName): Promise<LocalBranch[]>;
  // Si el commit está en el repositorio local (solo se puede replicar lo que Minigit tiene).
  hasCommit(name: MirrorName, commit: CommitSha): Promise<boolean>;
  // Commit al que apunta ahora una rama del repositorio local, o null si no existe.
  branchHead(name: MirrorName, branch: BranchName): Promise<CommitSha | null>;
  // Si `ancestor` está en la historia de `descendant` (o es el mismo commit).
  isAncestor(name: MirrorName, ancestor: CommitSha, descendant: CommitSha): Promise<boolean>;
  // Commits de la historia de `commit` que no están en la de `exclude` (lo que se perdería al sustituir
  // `commit` por `exclude`): el total y los `limit` más recientes.
  commitsOnlyIn(
    name: MirrorName,
    commit: CommitSha,
    exclude: CommitSha,
    limit: number,
  ): Promise<{ readonly total: number; readonly commits: readonly CommitSummary[] }>;
  // Mueve una rama de `from` (null: no existe) a `to`, solo si sigue en `from`. Devuelve false si otro
  // cambio se adelantó; así nunca se pisa un push que llegue a la vez.
  advanceBranch(name: MirrorName, branch: BranchName, to: CommitSha, from: CommitSha | null): Promise<boolean>;
  // Rama por defecto (a la que apunta HEAD), o null si no hay.
  defaultBranch(name: MirrorName): Promise<BranchName | null>;
  // Cambia la rama por defecto (la que se clona). La rama tiene que existir.
  setDefaultBranch(name: MirrorName, branch: BranchName): Promise<void>;
  // Objeto al que apunta una etiqueta (sin seguir las anotadas), o null si no existe.
  tagTarget(name: MirrorName, tag: TagName): Promise<string | null>;
  // Borra una rama o etiqueta (`ref` completo) solo si sigue en `expected`. Devuelve false si cambió.
  // Al borrar una rama, borra también lo traído de las plataformas para ella.
  deleteRef(name: MirrorName, ref: string, expected: string): Promise<boolean>;
  // Mientras está ocupado (reason no es null), el repositorio rechaza los push explicando el motivo.
  setBusy(name: MirrorName, reason: string | null): Promise<void>;
  isBusy(name: MirrorName): Promise<boolean>;
  // Un proyecto archivado rechaza los push con un mensaje que dice cómo desarchivarlo.
  setArchived(name: MirrorName, archived: boolean): Promise<void>;
  // Cambia el nombre del repositorio local (después hay que volver a prepararlo con provision).
  rename(from: MirrorName, to: MirrorName): Promise<void>;
  // Borra el repositorio local.
  remove(name: MirrorName): Promise<void>;
  // Deja el repositorio local vacío, como recién creado.
  reset(name: MirrorName): Promise<void>;
}
