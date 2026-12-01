// Conectores de plataforma disponibles. Cada plataforma (un servicio git) es un conector independiente
// que se registra desde fuera; la aplicación solo conoce esta descripción.
export interface ConnectorInfo {
  readonly id: string;
  readonly label: string;
  // Tiene las credenciales que necesita.
  readonly configured: boolean;
  // Ejemplo de dirección de repositorio, para la interfaz.
  readonly urlExample: string;
}



export interface ConnectorCatalog {
  list(): readonly ConnectorInfo[];
  // Si la dirección es un repositorio de esa plataforma. Minigit solo trabaja con remotos que su conector acepta.
  accepts(platform: string, remote: string): boolean;
}
