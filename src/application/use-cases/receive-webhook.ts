import { DomainError } from '../../domain/errors.ts';
import { platformId } from '../../domain/platform.ts';
import { branchName, commitSha, mirrorName, type BranchName, type MirrorName } from '../../domain/values.ts';
import type { PlatformPuller } from '../platform-puller.ts';
import type { ReceiveWebhook, WebhookInput, WebhookResultView } from '../ports/in/minigit.ts';
import type { ConnectorCatalog } from '../ports/out/connector-catalog.ts';
import type { MirrorCatalog } from '../ports/out/mirror-catalog.ts';
import type { Notifier } from '../ports/out/notifier.ts';
import type { SyncRecordStore } from '../ports/out/sync-record-store.ts';
import type { WebhookSecrets } from '../ports/out/webhook-secrets.ts';

export interface ReceiveWebhookDeps {
  readonly catalog: MirrorCatalog;
  readonly records: SyncRecordStore;
  readonly connectors: ConnectorCatalog;
  readonly notifier: Notifier;
  readonly secrets: WebhookSecrets;
  readonly puller: PlatformPuller;
}

// Un cambio hecho directamente en una plataforma: la plataforma avisa (webhook), Minigit trae la rama y,
// si es un avance limpio sobre la suya, la adopta y la replica en las demás. Si la historia es distinta,
// lo marca como divergencia sin sobrescribir nada.
// El aviso se verifica y se responde enseguida (las plataformas esperan poco); el trabajo va después,
// en serie con el resto de operaciones del espejo.
export class ReceiveWebhookUseCase implements ReceiveWebhook {
  readonly #deps: ReceiveWebhookDeps;
  readonly #running = new Set<Promise<void>>();

  constructor(deps: ReceiveWebhookDeps) {
    this.#deps = deps;
  }

  async execute(input: WebhookInput): Promise<WebhookResultView> {
    const { catalog, records, connectors, secrets } = this.#deps;
    const name = mirrorName(input.mirror);
    const platform = platformId(input.platform);
    const mirror = await catalog.get(name);
    if (!mirror || !mirror.has(platform)) throw DomainError.notFound(`No hay un espejo ${name} con la plataforma ${platform}.`);

    const event = connectors.parseWebhook(platform, {
      headers: input.headers,
      body: input.body,
      secret: await secrets.secretFor(name, platform),
    });
    switch (event.kind) {
      case 'unauthorized':
        throw DomainError.unauthorized('La firma del aviso no es válida.');
      case 'ping':
        return { status: 'ignored', detail: 'Prueba recibida: el webhook está bien configurado.' };
      case 'ignored':
        return { status: 'ignored', detail: event.reason };
      case 'tag':
        this.#background(name, () => this.#deps.puller.pullTags(mirror, platform));
        return { status: 'accepted', detail: 'Se traerán y replicarán las etiquetas.' };
      case 'branch': {
        if (event.commit === null) {
          return { status: 'ignored', detail: 'Borrado de rama: Minigit no replica los borrados hechos en una plataforma.' };
        }
        let branch: BranchName;
        try {
          branch = branchName(event.branch);
          commitSha(event.commit);
        } catch (error) {
          return { status: 'ignored', detail: (error as Error).message };
        }
        // Lo normal tras replicar Minigit: la plataforma avisa del commit que ya es la referencia común.
        const record = await records.get(name, branch);
        if (record?.isSyncedAt(commitSha(event.commit))) return { status: 'ignored', detail: 'Ya estaba sincronizado.' };
        this.#background(name, () => this.#deps.puller.pullBranch(mirror, platform, branch));
        return { status: 'accepted', detail: `Se traerá ${branch} y se replicará.` };
      }
    }
  }

  // Para pruebas y paradas ordenadas: espera a que termine el trabajo pendiente.
  async whenIdle(): Promise<void> {
    while (this.#running.size > 0) await Promise.allSettled([...this.#running]);
  }

  #background(mirror: MirrorName, work: () => Promise<void>): void {
    const job = work().catch(async (error: unknown) => {
      await this.#deps.notifier
        .incident({
          mirror,
          title: 'No se pudo procesar un aviso de una plataforma',
          detail: error instanceof Error ? error.message : String(error),
        })
        .catch(() => undefined);
    });
    this.#running.add(job);
    void job.finally(() => this.#running.delete(job));
  }
}
