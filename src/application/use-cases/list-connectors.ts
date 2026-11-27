import type { ConnectorView, ListConnectors } from '../ports/in/minigit.ts';
import type { ConnectorCatalog } from '../ports/out/connector-catalog.ts';

export class ListConnectorsUseCase implements ListConnectors {
  readonly #connectors: ConnectorCatalog;

  constructor(deps: { readonly connectors: ConnectorCatalog }) {
    this.#connectors = deps.connectors;
  }

  async execute(): Promise<ConnectorView[]> {
    return this.#connectors.list().map((c) => ({
      id: c.id,
      label: c.label,
      configured: c.configured,
      urlExample: c.urlExample,
    }));
  }
}
