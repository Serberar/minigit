import type { OutcomeView, SyncResultView } from './mirrors.ts';

// Resolver divergencias y borrar ramas o etiquetas: lo que se pierde y lo que pasa en cada plataforma.

export interface CommitView {
  readonly sha: string;
  readonly subject: string;
  readonly author: string;
  readonly date: string;
}

// Commits que desaparecerían de un sitio (Minigit o una plataforma) con una opción de resolución.
export interface LossView {
  // "minigit" o el identificador de la plataforma.
  readonly where: string;
  readonly label: string;
  readonly total: number;
  // Los más recientes (como mucho 50).
  readonly commits: readonly CommitView[];
}

export interface ResolutionOptionView {
  // "minigit" o la plataforma cuya versión se conserva.
  readonly keep: string;
  readonly label: string;
  readonly commit: string;
  // Vacío si no se pierde nada en ningún sitio.
  readonly losses: readonly LossView[];
}

export interface ResolutionPreviewView {
  readonly mirror: string;
  readonly branch: string;
  // Dónde está la rama ahora en Minigit y en cada plataforma (null: no existe allí).
  readonly heads: readonly { readonly where: string; readonly label: string; readonly commit: string | null }[];
  readonly options: readonly ResolutionOptionView[];
  // Se devuelve tal cual al resolver: si algo cambió desde esta vista, la resolución se rechaza.
  readonly confirm: string;
}

// Qué se perdería con cada forma de resolver una divergencia. Trae lo que haga falta de las plataformas,
// pero no cambia ninguna rama.
export interface PreviewResolution {
  execute(input: { mirror: string; branch: string }): Promise<ResolutionPreviewView>;
}

// Resuelve una divergencia quedándose con la versión de Minigit o con la de una plataforma: esa pasa a
// estar en Minigit y en todas las plataformas, aunque haya que sustituir historia. Exige el `confirm` de
// la vista previa: si algo cambió desde entonces, no hace nada.
export interface ResolveDivergence {
  execute(input: { mirror: string; branch: string; keep: string; confirm: string }): Promise<SyncResultView>;
}

export type RefKind = 'branch' | 'tag';

export interface RefDeletionPreviewView {
  readonly mirror: string;
  readonly kind: RefKind;
  readonly name: string;
  // Dónde existe y en qué commit (u objeto, en las etiquetas anotadas); null: no existe allí.
  readonly places: readonly { readonly where: string; readonly label: string; readonly commit: string | null }[];
  // Se devuelve tal cual al borrar: si algo cambió desde esta vista, no se borra nada.
  readonly confirm: string;
}

export interface RefDeletionView {
  readonly mirror: string;
  readonly kind: RefKind;
  readonly name: string;
  // Si se borró de Minigit: solo cuando se borró (o ya no estaba) en todas las plataformas.
  readonly deleted: boolean;
  // Por qué no se borró de Minigit, o null.
  readonly note: string | null;
  readonly outcomes: readonly OutcomeView[];
}

// Dónde está una rama o etiqueta antes de borrarla en todas partes. No cambia nada.
export interface PreviewRefDeletion {
  execute(input: { mirror: string; kind: RefKind; name: string }): Promise<RefDeletionPreviewView>;
}

// Borra una rama o etiqueta en todas las plataformas y en Minigit. Exige el `confirm` de la vista previa.
// En cada sitio se borra solo si sigue donde estaba; si alguna plataforma falla, Minigit la conserva (y se
// puede repetir). La rama por defecto no se puede borrar.
export interface DeleteRef {
  execute(input: { mirror: string; kind: RefKind; name: string; confirm: string }): Promise<RefDeletionView>;
}
