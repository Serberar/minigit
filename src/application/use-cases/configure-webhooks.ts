import { DomainError } from '../../domain/errors.ts';
import { plainText, mirrorName } from '../../domain/values.ts';
import type { ConfigureWebhooks, OutcomeView } from '../ports/in/minigit.ts';
import type { ConnectorCatalog } from '../ports/out/connector-catalog.ts';
import type { MirrorCatalog } from '../ports/out/mirror-catalog.ts';
import type { PlatformApi } from '../ports/out/platform-api.ts';
import type { WebhookSecrets } from '../ports/out/webhook-secrets.ts';
import { labelsFrom } from '../views.ts';

export interface ConfigureWebhooksDeps {
  readonly catalog: MirrorCatalog;
  readonly connectors: ConnectorCatalog;
  readonly secrets: WebhookSecrets;
  readonly api: PlatformApi;
  // Dirección del servidor a la que llaman las plataformas.
  readonly baseUrl: string;
}

const LOCAL_HOSTS = /^(localhost|127(?:\.\d+){3}|\[::1\]|0\.0\.0\.0)$/i;

// Las plataformas tienen que poder llegar a Minigit: con una dirección local, el webhook nunca funcionaría.
export function publicBaseUrl(baseUrl: string): boolean {
  try {
    return !LOCAL_HOSTS.test(new URL(baseUrl).hostname);
  } catch {
    return false;
  }
}

// Crea o actualiza en cada plataforma del espejo el webhook de push que avisa a Minigit.
// Cada plataforma va por separado: un fallo en una no impide las demás.
export class ConfigureWebhooksUseCase implements ConfigureWebhooks {
  readonly #deps: ConfigureWebhooksDeps;

  constructor(deps: ConfigureWebhooksDeps) {
    this.#deps = deps;
  }

  async execute(input: { mirror: string }): Promise<OutcomeView[]> {
    const { catalog, connectors, secrets, api, baseUrl } = this.#deps;
    const name = mirrorName(input.mirror);
    const mirror = await catalog.get(name);
    if (!mirror) throw DomainError.notFound(`No existe el espejo ${name}.`);
    if (!publicBaseUrl(baseUrl)) {
      throw DomainError.validation(
        'Minigit no tiene una dirección pública (MINIGIT_PUBLIC_URL): las plataformas no podrían avisarle.',
      );
    }
    const labelOf = labelsFrom(connectors);
    return Promise.all(
      mirror.targets.map(async (t): Promise<OutcomeView> => {
        const label = labelOf(t.platform);
        if (!api.canAutomate(t.platform)) {
          return { platform: t.platform, label, result: 'failed', detail: `Falta el token de ${label}.` };
        }
        try {
          const done = await api.ensureWebhook(t.platform, {
            remote: t.remote,
            url: `${baseUrl}/webhooks/${name}/${t.platform}`,
            secret: await secrets.secretFor(name, t.platform),
          });
          return { platform: t.platform, label, result: 'ok', detail: done === 'created' ? 'Webhook creado.' : 'Webhook actualizado.' };
        } catch (error) {
          return { platform: t.platform, label, result: 'failed', detail: plainText(error instanceof Error ? error.message : String(error)) };
        }
      }),
    );
  }
}
