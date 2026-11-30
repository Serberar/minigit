// Qué tipo de cosa pasó: gestión de espejos, borrados de ramas o etiquetas, sincronización hecha a mano,
// personas, issues o una incidencia.
export type ActivityKind = 'mirror' | 'ref' | 'sync' | 'people' | 'issue' | 'incident';

export interface ActivityEntry {
  readonly at: Date;
  readonly kind: ActivityKind;
  readonly mirror: string | null;
  // Frase corta que se muestra tal cual.
  readonly summary: string;
  // ok: hecho; warn: hecho a medias (alguna plataforma falló); error: no se pudo.
  readonly result: 'ok' | 'warn' | 'error';
  readonly details: readonly string[];
}

// Registro de actividad: solo se añade. Guarda las últimas entradas (las más antiguas se descartan).
export interface ActivityLog {
  record(entry: ActivityEntry): Promise<void>;
  // Las más recientes primero; `before` para pedir las anteriores.
  list(options: { mirror?: string | undefined; before?: Date | undefined; limit: number }): Promise<ActivityEntry[]>;
}
