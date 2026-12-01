import type { CommitView } from './history.ts';

// Explorador del repositorio: ramas, etiquetas, historia, commits y archivos.

export interface RefView {
  readonly name: string;
  readonly commit: string;
  readonly date: string;
  readonly subject: string;
  readonly author: string;
}

export interface RefsView {
  readonly defaultBranch: string | null;
  readonly branches: readonly RefView[];
  readonly tags: readonly RefView[];
}

export interface LogView {
  readonly ref: string;
  readonly commit: string;
  readonly path: string;
  readonly commits: readonly CommitView[];
  // Hay más commits después de estos (para pedir la página siguiente con skip).
  readonly more: boolean;
}

export interface ChangedFileView {
  readonly path: string;
  readonly oldPath: string | null;
  readonly status: 'A' | 'M' | 'D' | 'R' | 'C' | 'T';
  readonly additions: number | null;
  readonly deletions: number | null;
}

export interface CommitDetailView {
  readonly sha: string;
  readonly parents: readonly string[];
  readonly author: string;
  readonly email: string;
  readonly date: string;
  readonly committer: string;
  readonly committedAt: string;
  readonly message: string;
  readonly files: readonly ChangedFileView[];
  readonly patch: string;
  // Las diferencias eran demasiado grandes y se muestran cortadas.
  readonly truncated: boolean;
}

export interface FileView {
  readonly ref: string;
  readonly commit: string;
  readonly path: string;
  readonly size: number;
  readonly binary: boolean;
  readonly text: string | null;
  readonly truncated: boolean;
  readonly lfs: { readonly oid: string; readonly size: number; readonly present: boolean } | null;
}

export interface TreeView {
  readonly ref: string;
  readonly commit: string;
  readonly path: string;
  readonly entries: readonly { readonly name: string; readonly path: string; readonly type: 'tree' | 'blob' | 'symlink' | 'submodule'; readonly size: number | null }[];
  // El README de esa carpeta, si hay.
  readonly readme: FileView | null;
}

export interface RawFileView {
  readonly name: string;
  readonly size: number;
  readonly data: AsyncIterable<Uint8Array>;
}

// El contenido del repositorio de un espejo: ramas y etiquetas, historia, cambios de cada commit y archivos.
// `ref` es una rama, una etiqueta o un commit; sin ella, la rama por defecto.
export interface ExploreRepository {
  refs(input: { mirror: string }): Promise<RefsView>;
  log(input: { mirror: string; ref?: string | undefined; path?: string | undefined; skip?: number | undefined }): Promise<LogView>;
  commit(input: { mirror: string; sha: string }): Promise<CommitDetailView>;
  tree(input: { mirror: string; ref?: string | undefined; path?: string | undefined }): Promise<TreeView>;
  file(input: { mirror: string; ref?: string | undefined; path: string }): Promise<FileView>;
  raw(input: { mirror: string; ref?: string | undefined; path: string }): Promise<RawFileView>;
}
