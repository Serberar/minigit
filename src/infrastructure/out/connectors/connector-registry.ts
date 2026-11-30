import type { ConnectorCatalog, ConnectorInfo, WebhookEvent, WebhookRequest } from '../../../application/ports/out/connector-catalog.ts';
import type {
  AccountInfo,
  Collaborator,
  Invitation,
  IssueSummary,
  Permission,
  PullRequestSummary,
  CreatedRepository,
  RemoteRepository,
  RepositoryPatch,
  RepositorySettings,
  PlatformApi,
  RepositoryRequest,
  WebhookRequest as WebhookSetup,
} from '../../../application/ports/out/platform-api.ts';
import type { PlatformApiClient } from './api/rest.ts';
import { forgejoConnectors } from './forgejo.ts';
import { githubConnectors } from './github.ts';
import { gitlabConnectors } from './gitlab.ts';
import type { PlatformConnector } from './platform-connector.ts';

// Registro de conectores. Expone a la aplicación qué plataformas hay, y a git las credenciales de cada una.
export class ConnectorRegistry implements ConnectorCatalog, PlatformApi {
  #connectors: ReadonlyMap<string, PlatformConnector>;

  constructor(connectors: readonly PlatformConnector[]) {
    this.#connectors = mapOf(connectors);
  }

  // Cambia todos los conectores de golpe (al cambiar las credenciales en la app de escritorio). Lo que ya
  // está en marcha termina con los de antes; lo siguiente usa los nuevos.
  replace(connectors: readonly PlatformConnector[]): void {
    this.#connectors = mapOf(connectors);
  }

  list(): readonly ConnectorInfo[] {
    return [...this.#connectors.values()].map((c) => ({
      id: c.id,
      label: c.label,
      configured: c.configured,
      urlExample: c.urlExample,
    }));
  }

  accepts(platform: string, remote: string): boolean {
    return this.#connectors.get(platform)?.accepts(remote) ?? false;
  }

  parseWebhook(platform: string, request: WebhookRequest): WebhookEvent {
    const connector = this.#connectors.get(platform);
    return connector ? connector.parseWebhook(request) : { kind: 'unauthorized' };
  }

  canAutomate(platform: string): boolean {
    return (this.#connectors.get(platform)?.api ?? null) !== null;
  }

  account(platform: string): Promise<AccountInfo> {
    return this.#api(platform).account();
  }

  listRepositories(platform: string, limit: number): Promise<RemoteRepository[]> {
    return this.#api(platform).listRepositories(limit);
  }

  repositorySettings(platform: string, remote: string): Promise<RepositorySettings> {
    return this.#api(platform).repositorySettings(remote);
  }

  updateRepository(platform: string, remote: string, patch: RepositoryPatch): Promise<RepositorySettings> {
    return this.#api(platform).updateRepository(remote, patch);
  }

  collaborators(platform: string, remote: string): Promise<{ members: Collaborator[]; invitations: Invitation[] }> {
    return this.#api(platform).collaborators(remote);
  }

  addCollaborator(platform: string, remote: string, login: string, permission: Permission): Promise<'added' | 'invited'> {
    return this.#api(platform).addCollaborator(remote, login, permission);
  }

  removeCollaborator(platform: string, remote: string, login: string): Promise<void> {
    return this.#api(platform).removeCollaborator(remote, login);
  }

  addSshKey(platform: string, title: string, key: string): Promise<void> {
    return this.#api(platform).addSshKey(title, key);
  }

  cancelInvitation(platform: string, remote: string, id: string): Promise<void> {
    return this.#api(platform).cancelInvitation(remote, id);
  }

  issues(platform: string, remote: string, state: 'open' | 'closed', limit: number): Promise<IssueSummary[]> {
    return this.#api(platform).issues(remote, state, limit);
  }

  createIssue(platform: string, remote: string, issue: { title: string; body: string }): Promise<IssueSummary> {
    return this.#api(platform).createIssue(remote, issue);
  }

  setIssueState(platform: string, remote: string, number: number, state: 'open' | 'closed'): Promise<void> {
    return this.#api(platform).setIssueState(remote, number, state);
  }

  pullRequests(platform: string, remote: string, state: 'open' | 'closed', limit: number): Promise<PullRequestSummary[]> {
    return this.#api(platform).pullRequests(remote, state, limit);
  }

  createRepository(platform: string, request: RepositoryRequest): Promise<CreatedRepository> {
    return this.#api(platform).createRepository(request);
  }

  ensureWebhook(platform: string, request: WebhookSetup): Promise<'created' | 'updated'> {
    return this.#api(platform).ensureWebhook(request);
  }

  removeWebhook(platform: string, request: { remote: string; url: string }): Promise<'removed' | 'absent'> {
    return this.#api(platform).removeWebhook(request);
  }

  #api(platform: string): PlatformApiClient {
    const api = this.#connectors.get(platform)?.api;
    if (!api) throw new Error(`El conector ${platform} no tiene credenciales para usar la API.`);
    return api;
  }

  authHeader(platform: string, remote: string): string | null {
    return this.#connectors.get(platform)?.authHeader(remote) ?? null;
  }

  secrets(): readonly string[] {
    return [...this.#connectors.values()].flatMap((c) => c.secrets);
  }
}

// Conectores incluidos. Para añadir una plataforma: un archivo nuevo en esta carpeta y una línea aquí.
function mapOf(connectors: readonly PlatformConnector[]): ReadonlyMap<string, PlatformConnector> {
  const map = new Map<string, PlatformConnector>();
  for (const c of connectors) {
    if (map.has(c.id)) throw new Error(`Conector duplicado: ${c.id}`);
    map.set(c.id, c);
  }
  return map;
}

export function builtInConnectors(env: NodeJS.ProcessEnv): PlatformConnector[] {
  // Cada plataforma con su cuenta principal y las extra que se definan.
  return [...githubConnectors(env), ...gitlabConnectors(env), ...forgejoConnectors(env)];
}
