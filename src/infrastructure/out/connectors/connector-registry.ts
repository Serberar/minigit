import type { ConnectorCatalog, ConnectorInfo, WebhookEvent, WebhookRequest } from '../../../application/ports/out/connector-catalog.ts';
import { forgejoConnector } from './forgejo.ts';
import { githubConnector } from './github.ts';
import { gitlabConnector } from './gitlab.ts';
import type { PlatformConnector } from './platform-connector.ts';

// Registro de conectores. Expone a la aplicación qué plataformas hay, y a git las credenciales de cada una.
export class ConnectorRegistry implements ConnectorCatalog {
  readonly #connectors: ReadonlyMap<string, PlatformConnector>;

  constructor(connectors: readonly PlatformConnector[]) {
    const map = new Map<string, PlatformConnector>();
    for (const c of connectors) {
      if (map.has(c.id)) throw new Error(`Conector duplicado: ${c.id}`);
      map.set(c.id, c);
    }
    this.#connectors = map;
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

  authHeader(platform: string, remote: string): string | null {
    return this.#connectors.get(platform)?.authHeader(remote) ?? null;
  }

  secrets(): readonly string[] {
    return [...this.#connectors.values()].flatMap((c) => c.secrets);
  }
}

// Conectores incluidos. Para añadir una plataforma: un archivo nuevo en esta carpeta y una línea aquí.
export function builtInConnectors(env: NodeJS.ProcessEnv): PlatformConnector[] {
  return [githubConnector(env), gitlabConnector(env), forgejoConnector(env)];
}
