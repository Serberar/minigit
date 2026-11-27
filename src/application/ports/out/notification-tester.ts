// Prueba los canales de aviso configurados (por ejemplo, manda un correo de prueba). Lanza un error si falla.
export interface NotificationTester {
  // Descripción de cada canal probado; vacío si no hay ninguno que se pueda probar.
  test(): Promise<string[]>;
}
