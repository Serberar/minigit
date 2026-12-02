import type {
  AccountInfo,
  Collaborator,
  CreatedRepository,
  Invitation,
  IssueSummary,
  Permission,
  PullRequestSummary,
  RemoteRepository,
  RepositoryPatch,
  RepositoryRequest,
  RepositorySettings,
  TokenPermissions,
} from '../../../../application/ports/out/platform-api.ts';

// Lo que sabe hacer con su API el conector de una plataforma.
export interface PlatformApiClient {
  account(): Promise<AccountInfo>;
  tokenPermissions(): Promise<TokenPermissions | null>;
  repositorySettings(remote: string): Promise<RepositorySettings>;
  issues(remote: string, state: 'open' | 'closed', limit: number): Promise<IssueSummary[]>;
  createIssue(remote: string, issue: { title: string; body: string }): Promise<IssueSummary>;
  setIssueState(remote: string, number: number, state: 'open' | 'closed'): Promise<void>;
  pullRequests(remote: string, state: 'open' | 'closed', limit: number): Promise<PullRequestSummary[]>;
  collaborators(remote: string): Promise<{ members: Collaborator[]; invitations: Invitation[] }>;
  addCollaborator(remote: string, login: string, permission: Permission): Promise<'added' | 'invited'>;
  removeCollaborator(remote: string, login: string): Promise<void>;
  cancelInvitation(remote: string, id: string): Promise<void>;
  updateRepository(remote: string, patch: RepositoryPatch): Promise<RepositorySettings>;
  deleteRepository(remote: string): Promise<'deleted' | 'missing'>;
  listRepositories(limit: number): Promise<RemoteRepository[]>;
  createRepository(request: RepositoryRequest): Promise<CreatedRepository>;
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
  return (await call<T>(options, method, `${options.base}${path}`, body)).data;
}

// Como rest, con las cabeceras de la respuesta.
export function restWithHeaders<T>(options: RestOptions, method: string, path: string): Promise<{ data: T; headers: Headers }> {
  return call<T>(options, method, `${options.base}${path}`);
}

// Los permisos que necesita Minigit y los que tiene el token: los que faltan y cómo se arregla.
export interface Needed {
  readonly name: string;
  readonly why: string;
  readonly feature: 'delete' | null;
}

export function missingFrom(needed: readonly Needed[], granted: readonly string[], howToFix: (names: string) => string): TokenPermissions {
  const have = new Set(granted.map((s) => s.trim().toLowerCase()).filter(Boolean));
  const missing = needed.filter((n) => !have.has(n.name));
  const names = missing.map((m) => `"${m.name}"`).join(missing.length === 2 ? ' y ' : ', ');
  return { missing, howToFix: missing.length ? howToFix(names) : '' };
}

// Todas las páginas de un listado (como mucho `limit` elementos). La página siguiente llega en la cabecera
// Link (rel="next") o en x-next-page; solo se sigue si es de la misma API, para que el token no salga de ahí.
export async function restList<T>(options: RestOptions, path: string, limit: number): Promise<T[]> {
  const items: T[] = [];
  let url: string | null = `${options.base}${path}`;
  for (let page = 0; url && items.length < limit && page < 100; page++) {
    const { data, headers } = await call<T[]>(options, 'GET', url);
    if (!Array.isArray(data)) break;
    items.push(...data);
    url = nextPage(options, url, headers);
  }
  return items.slice(0, limit);
}

function nextPage(options: RestOptions, current: string, headers: Headers): string | null {
  const link = headers.get('link') ?? '';
  const next = /<([^>]+)>\s*;\s*rel="next"/.exec(link)?.[1];
  let url: string | null = null;
  if (next) url = new URL(next, current).toString();
  else if (headers.get('x-next-page')) {
    const u = new URL(current);
    u.searchParams.set('page', headers.get('x-next-page')!);
    url = u.toString();
  }
  return url && url.startsWith(`${options.base}/`) ? url : null;
}

async function call<T>(options: RestOptions, method: string, url: string, body?: unknown): Promise<{ data: T; headers: Headers }> {
  let response: Response;
  try {
    response = await fetch(url, {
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
  return { data: data as T, headers: response.headers };
}

export const text = (value: unknown): string => (typeof value === 'string' ? value : '');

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

// Borra con DELETE: lo que ya no está (404) no es un error.
export async function deleteOrMissing(options: RestOptions, path: string): Promise<'deleted' | 'missing'> {
  try {
    await rest(options, 'DELETE', path);
    return 'deleted';
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return 'missing';
    throw error;
  }
}
