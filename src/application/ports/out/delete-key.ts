// La clave que pide Minigit antes de borrar un repositorio en los servicios. Solo se guarda su huella: nunca
// la clave tal cual.
export interface DeleteKeyStore {
  isSet(): Promise<boolean>;
  set(key: string): Promise<void>;
  // Si la clave es la guardada (false si no hay ninguna).
  verify(key: string): Promise<boolean>;
}
