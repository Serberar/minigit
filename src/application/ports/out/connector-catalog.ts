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

// Aviso recibido de una plataforma, tal como llegó por HTTP.
export interface WebhookRequest {
  // Cabeceras en minúsculas.
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
  // Secreto compartido con la plataforma para este espejo.
  readonly secret: string;
}

// Lo que dice el aviso, ya verificado por el conector de su plataforma.
export type WebhookEvent =
  // La firma o el token no son válidos: el aviso no viene de la plataforma.
  | { readonly kind: 'unauthorized' }
  // Prueba de la plataforma al configurar el webhook.
  | { readonly kind: 'ping' }
  // Una rama ha cambiado. commit null: la rama se ha borrado.
  | { readonly kind: 'branch'; readonly branch: string; readonly commit: string | null }
  // Alguna etiqueta ha cambiado.
  | { readonly kind: 'tag' }
  // Otro tipo de aviso que Minigit no usa.
  | { readonly kind: 'ignored'; readonly reason: string };

export interface ConnectorCatalog {
  list(): readonly ConnectorInfo[];
  // Si la dirección es un repositorio de esa plataforma. Minigit solo trabaja con remotos que su conector acepta.
  accepts(platform: string, remote: string): boolean;
  // Verifica y traduce un aviso (webhook) de esa plataforma.
  parseWebhook(platform: string, request: WebhookRequest): WebhookEvent;
}
