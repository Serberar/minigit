import type { WebhookEvent, WebhookRequest } from '../../../application/ports/out/connector-catalog.ts';
import type { PlatformApiClient } from './api/rest.ts';
import type { WebhookFormat } from './webhooks.ts';

// Un conector de plataforma. Añadir una plataforma nueva es escribir uno de estos y registrarlo en la raíz:
// el núcleo de Minigit no cambia.
export interface PlatformConnector {
  readonly id: string;
  readonly label: string;
  readonly urlExample: string;
  readonly configured: boolean;
  // Si la dirección es un repositorio de esta plataforma.
  accepts(remote: string): boolean;
  // Valor de la cabecera Authorization para operaciones git con ese remoto, o null si no aplica.
  authHeader(remote: string): string | null;
  // Valores que nunca deben aparecer en mensajes.
  readonly secrets: readonly string[];
  // Verifica y traduce un aviso (webhook) de la plataforma.
  parseWebhook(request: WebhookRequest): WebhookEvent;
  // Cliente de la API de la plataforma, si hay credenciales para usarla.
  readonly api: PlatformApiClient | null;
}

export interface TokenConnectorOptions {
  readonly id: string;
  readonly label: string;
  readonly urlExample: string;
  // Hosts de la plataforma (con puerto si no es el estándar). Solo se aceptan remotos de estos hosts,
  // y solo a ellos se envía el token.
  readonly hosts: readonly string[];
  readonly user: string | undefined;
  readonly token: string | undefined;
  readonly webhooks: WebhookFormat;
  // Crea el cliente de la API con el token (solo se llama si hay token).
  readonly api?: (token: string) => PlatformApiClient;
}

// Conector que se autentica por HTTPS con usuario y token (Basic), como hacen las forjas git habituales.
export class TokenConnector implements PlatformConnector {
  readonly id: string;
  readonly label: string;
  readonly urlExample: string;
  readonly #hosts: ReadonlySet<string>;
  readonly #hostnames: ReadonlySet<string>;
  readonly #user: string | undefined;
  readonly #token: string | undefined;
  readonly #webhooks: WebhookFormat;
  readonly api: PlatformApiClient | null;

  constructor(options: TokenConnectorOptions) {
    this.id = options.id;
    this.label = options.label;
    this.urlExample = options.urlExample;
    this.#hosts = new Set(options.hosts.map((h) => h.toLowerCase()));
    this.#hostnames = new Set(options.hosts.map((h) => h.toLowerCase().replace(/:\d+$/, '')));
    this.#user = options.user?.trim() || undefined;
    this.#token = options.token?.trim() || undefined;
    this.#webhooks = options.webhooks;
    this.api = this.#token && options.api ? options.api(this.#token) : null;
  }

  get configured(): boolean {
    return Boolean(this.#user && this.#token);
  }

  get secrets(): readonly string[] {
    return this.#token ? [this.#token] : [];
  }

  // Acepta https://host/ruta, git@host:ruta y ssh://usuario@host/ruta, siempre del host de la plataforma.
  accepts(remote: string): boolean {
    const scp = SCP_LIKE.exec(remote);
    if (scp) return this.#hostnames.has(scp[2]!.toLowerCase()) && validPath(scp[3]!);
    const url = parseUrl(remote);
    // Sin credenciales en la URL: el token lo pone el conector.
    if (!url || (url.protocol === 'https:' && url.username) || url.password || url.search || url.hash) return false;
    if (url.protocol === 'https:') return this.#hosts.has(url.host.toLowerCase()) && validPath(url.pathname);
    if (url.protocol === 'ssh:') {
      if (url.username && !SSH_USER.test(url.username)) return false;
      return this.#hostnames.has(url.hostname.toLowerCase()) && validPath(url.pathname);
    }
    return false;
  }

  parseWebhook(request: WebhookRequest): WebhookEvent {
    return this.#webhooks.parse(request);
  }

  authHeader(remote: string): string | null {
    if (!this.#user || !this.#token) return null;
    const url = parseUrl(remote);
    if (!url || url.protocol !== 'https:' || !this.#hosts.has(url.host.toLowerCase())) return null;
    return `Basic ${Buffer.from(`${this.#user}:${this.#token}`).toString('base64')}`;
  }
}

// Usuario SSH: nunca empieza por guion (ssh lo tomaría como una opción).
const SSH_USER = /^[A-Za-z0-9._][A-Za-z0-9._-]*$/;
const SCP_LIKE = /^([A-Za-z0-9._][A-Za-z0-9._-]*)@([A-Za-z0-9.-]+):(?!\/\/)(.+)$/;

function parseUrl(remote: string): URL | null {
  try {
    return new URL(remote);
  } catch {
    return null;
  }
}

// Ruta de repositorio: al menos propietario/nombre, sin subir de carpeta ni partes que parezcan opciones.
function validPath(raw: string): boolean {
  const parts = raw.replace(/^\/+/, '').split('/').filter(Boolean);
  return parts.length >= 2 && !parts.some((p) => p === '..' || p === '.' || p.startsWith('-'));
}

// Host de una URL base de configuración (por ejemplo GITLAB_URL), o el valor por defecto.
export function hostOf(baseUrl: string | undefined, fallback: string): string {
  if (!baseUrl?.trim()) return fallback;
  try {
    return new URL(baseUrl).host;
  } catch {
    throw new Error(`URL de plataforma no válida: ${baseUrl}`);
  }
}
