export interface RepositoryRequest {
  // Cuenta u organización donde crearlo; null: la del token.
  readonly owner: string | null;
  readonly name: string;
  readonly private: boolean;
  readonly description: string;
}

export interface CreatedRepository {
  // Dirección del repositorio para git (HTTPS).
  readonly remote: string;
  // false: ya existía y se usa tal cual.
  readonly created: boolean;
}

export interface WebhookRequest {
  readonly remote: string;
  readonly url: string;
  readonly secret: string;
}

// Operaciones con la API de cada plataforma, a través de su conector. Lanzan un error con un mensaje claro
// si la plataforma lo rechaza (por ejemplo, el token no tiene permiso).
export interface PlatformApi {
  // Si el conector de la plataforma puede usar su API (tiene credenciales).
  canAutomate(platform: string): boolean;
  // Crea el repositorio; si ya existe, devuelve el existente.
  createRepository(platform: string, request: RepositoryRequest): Promise<CreatedRepository>;
  // Crea el webhook de push del repositorio, o actualiza el que ya apunta a esa dirección.
  ensureWebhook(platform: string, request: WebhookRequest): Promise<'created' | 'updated'>;
  // Quita el webhook que apunta a esa dirección, si lo hay.
  removeWebhook(platform: string, request: { remote: string; url: string }): Promise<'removed' | 'absent'>;
}
