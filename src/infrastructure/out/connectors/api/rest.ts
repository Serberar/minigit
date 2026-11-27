import type { CreatedRepository, RepositoryRequest, WebhookRequest } from '../../../../application/ports/out/platform-api.ts';

// Lo que sabe hacer con su API el conector de una plataforma.
export interface PlatformApiClient {
  createRepository(request: RepositoryRequest): Promise<CreatedRepository>;
  ensureWebhook(request: WebhookRequest): Promise<'created' | 'updated'>;
  removeWebhook(request: { remote: string; url: string }): Promise<'removed' | 'absent'>;
}

export class ApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

export interface RestOptions {
  // Raíz de la API, por ejemplo https://api.github.com.
  readonly base: string;
  readonly headers: Readonly<Record<string, string>>;
  // Para ocultarlo en los mensajes de error.
  readonly token: string;
  readonly label: string;
  readonly timeoutMs?: number;
}

// Llamada JSON a la API de una plataforma. Sin seguir redirecciones (el token no debe acabar en otro sitio)
// y con tiempo límite. Un error de la plataforma se convierte en un ApiError con su mensaje.
export async function rest<T>(options: RestOptions, method: string, path: string, body?: unknown): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${options.base}${path}`, {
      method,
      redirect: 'error',
      signal: AbortSignal.timeout(options.timeoutMs ?? 30_000),
      headers: {
        ...options.headers,
        'User-Agent': 'minigit',
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  } catch (error) {
    throw new ApiError(0, `${options.label} no responde: ${hide((error as Error).message, options.token)}`);
  }
  const text = await response.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  if (!response.ok) {
    throw new ApiError(response.status, `${options.label} respondió ${response.status}: ${hide(messageOf(data), options.token)}`);
  }
  return data as T;
}

// Ruta del repositorio (propietario/nombre, con subgrupos si los hay) a partir de su dirección git.
export function repositoryPath(remote: string): string {
  const scp = /^[^@/\s]+@[^:/\s]+:(.+)$/.exec(remote);
  let route = scp?.[1] ?? '';
  if (!scp) {
    try {
      route = new URL(remote).pathname;
    } catch {
      throw new ApiError(0, `No se reconoce la dirección del repositorio: ${remote}`);
    }
  }
  route = route.replace(/^\/+/, '').replace(/\/+$/, '').replace(/\.git$/i, '');
  if (!route.includes('/')) throw new ApiError(0, `No se reconoce la dirección del repositorio: ${remote}`);
  return route;
}

export const encode = (value: string): string => encodeURIComponent(value);

function messageOf(data: unknown): string {
  if (typeof data === 'string') return data.slice(0, 300) || 'sin detalles';
  if (data && typeof data === 'object') {
    const d = data as Record<string, unknown>;
    const parts = [d['message'], d['error'], d['errors']].filter((x) => x !== undefined && x !== null);
    if (parts.length) return JSON.stringify(parts.length === 1 ? parts[0] : parts).slice(0, 300);
  }
  return 'sin detalles';
}

function hide(text: string, token: string): string {
  return token ? text.split(token).join('***') : text;
}
