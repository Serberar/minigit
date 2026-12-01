// Repositorios que el usuario ha ocultado en Inicio (por ejemplo, los de un curso que ya no usa). Solo es una
// preferencia de la interfaz: no cambia nada en ningún servicio.
export interface HiddenRepositories {
  list(): Promise<string[]>;
  set(remotes: readonly string[], hidden: boolean): Promise<void>;
}
