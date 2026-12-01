// Actividad: todo lo que ha pasado.

export interface ActivityItemView {
  readonly at: string;
  // mirror, ref, sync, people, issue, incident o replication (el historial de réplicas de las ramas).
  readonly kind: string;
  readonly mirror: string | null;
  readonly branch: string | null;
  readonly summary: string;
  readonly result: 'ok' | 'warn' | 'error';
  readonly details: readonly string[];
}

export interface ActivityView {
  readonly items: readonly ActivityItemView[];
  readonly more: boolean;
  // Para pedir la página siguiente (before).
  readonly next: string | null;
}

// Todo lo que ha pasado, del más reciente al más antiguo, con filtros por espejo y tipo.
export interface ListActivity {
  execute(input: { mirror?: string | undefined; kind?: string | undefined; before?: string | undefined; limit?: number | undefined }): Promise<ActivityView>;
}
