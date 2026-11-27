import { DomainError } from '../../domain/errors.ts';
import { mirrorName } from '../../domain/values.ts';
import type { GetWebhooks, WebhookConfigView } from '../ports/in/minigit.ts';
import type { ConnectorCatalog } from '../ports/out/connector-catalog.ts';
import type { MirrorCatalog } from '../ports/out/mirror-catalog.ts';
import type { WebhookSecrets } from '../ports/out/webhook-secrets.ts';
import { labelsFrom } from '../views.ts';

export interface GetWebhooksDeps {
  readonly catalog: MirrorCatalog;
  readonly connectors: ConnectorCatalog;
  readonly secrets: WebhookSecrets;
  // Dirección del servidor a la que llaman las plataformas (la pública, si la hay).
  readonly baseUrl: string;
}

// Lo que hay que configurar en cada plataforma para que avise a Minigit de sus cambios.
export class GetWebhooksUseCase implements GetWebhooks {
  readonly #deps: GetWebhooksDeps;

  constructor(deps: GetWebhooksDeps) {
    this.#deps = deps;
  }

  async execute(input: { mirror: string }): Promise<WebhookConfigView[]> {
    const { catalog, connectors, secrets, baseUrl } = this.#deps;
    const name = mirrorName(input.mirror);
    const mirror = await catalog.get(name);
    if (!mirror) throw DomainError.notFound(`No existe el espejo ${name}.`);
    const labelOf = labelsFrom(connectors);
    return Promise.all(
      mirror.targets.map(async (t) => ({
        platform: t.platform,
        label: labelOf(t.platform),
        url: `${baseUrl}/webhooks/${name}/${t.platform}`,
        secret: await secrets.secretFor(name, t.platform),
      })),
    );
  }
}
