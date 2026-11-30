import type { CommitSha, MirrorName } from '../../../domain/values.ts';
import type { CommitSummary } from './local-repositories.ts';

export interface RefSummary {
  readonly name: string;
  readonly kind: 'branch' | 'tag';
  // Commit al que apunta (en las etiquetas anotadas, el de la etiqueta).
  readonly commit: CommitSha;
  readonly date: string;
  readonly subject: string;
  readonly author: string;
}

export interface CommitInfo {
  readonly sha: CommitSha;
  readonly parents: readonly CommitSha[];
  readonly author: string;
  readonly email: string;
  readonly date: string;
  readonly committer: string;
  readonly committedAt: string;
  readonly message: string;
}

export interface ChangedFile {
  readonly path: string;
  // Solo en los renombrados y copias.
  readonly oldPath: string | null;
  // A añadido, M modificado, D borrado, R renombrado, C copiado, T cambio de tipo.
  readonly status: 'A' | 'M' | 'D' | 'R' | 'C' | 'T';
  // null en los binarios.
  readonly additions: number | null;
  readonly deletions: number | null;
}

export interface CommitDetail {
  readonly info: CommitInfo;
  readonly files: readonly ChangedFile[];
  // Diferencias en formato unificado respecto al primer padre; cortadas si pasan del tope.
  readonly patch: string;
  readonly truncated: boolean;
}

export interface TreeEntry {
  readonly name: string;
  readonly path: string;
  readonly type: 'tree' | 'blob' | 'symlink' | 'submodule';
  // Solo en los archivos.
  readonly size: number | null;
}

export interface LfsPointer {
  readonly oid: string;
  readonly size: number;
  // Si Minigit tiene el archivo.
  readonly present: boolean;
}

export interface BlobContent {
  readonly size: number;
  readonly binary: boolean;
  // Texto (hasta el tope pedido), o null si es binario.
  readonly text: string | null;
  readonly truncated: boolean;
  // Si el archivo es un puntero de Git LFS.
  readonly lfs: LfsPointer | null;
}

export interface RawFile {
  readonly size: number;
  readonly data: AsyncIterable<Uint8Array>;
}

// Lectura del contenido del repositorio de un espejo: ramas, historia, cambios y archivos. Solo lee.
// `commit` es siempre un commit ya resuelto; `path`, una ruta relativa ya validada ("" es la raíz).
export interface RepositoryBrowser {
  refs(name: MirrorName): Promise<RefSummary[]>;
  // Resuelve una rama, una etiqueta o un commit (completo o abreviado) a su commit; null si no existe.
  resolve(name: MirrorName, ref: string): Promise<CommitSha | null>;
  log(name: MirrorName, commit: CommitSha, options: { skip: number; limit: number; path: string }): Promise<{ commits: CommitSummary[]; more: boolean }>;
  commit(name: MirrorName, sha: CommitSha, patchLimit: number): Promise<CommitDetail | null>;
  // null si la ruta no existe o no es una carpeta.
  tree(name: MirrorName, commit: CommitSha, path: string): Promise<TreeEntry[] | null>;
  // null si la ruta no existe o no es un archivo.
  blob(name: MirrorName, commit: CommitSha, path: string, limit: number): Promise<BlobContent | null>;
  // El archivo tal cual (si es de Git LFS y Minigit lo tiene, su contenido real).
  raw(name: MirrorName, commit: CommitSha, path: string): Promise<RawFile | null>;
}
