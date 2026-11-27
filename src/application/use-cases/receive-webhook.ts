import { DomainError } from '../../domain/errors.ts';
import type { Mirror } from '../../domain/mirror.ts';
import { platformId, type Platform } from '../../domain/platform.ts';
import { branchName, commitSha, mirrorName, type BranchName, type MirrorName } from '../../domain/values.ts';
import type { KeyedLock } from '../keyed-lock.ts';
import type { PushChange, PushTags, ReceiveWebhook, WebhookInput, WebhookResultView } from '../ports/in/minigit.ts';
import type { ConnectorCatalog } from '../ports/out/connector-catalog.ts';
import type { LocalRepositories } from '../ports/out/local-repositories.ts';
import type { MirrorCatalog } from '../ports/out/mirror-catalog.ts';
import type { Notifier } from '../ports/out/notifier.ts';
import type { RemoteGit, RemoteTarget } from '../ports/out/remote-git.ts';
import type { SyncRecordStore } from '../ports/out/sync-record-store.ts';
import type { WebhookSecrets } from '../ports/out/webhook-secrets.ts';
import { labelsFrom } from '../views.ts';

export interface ReceiveWebhookDeps {
  readonly catalog: MirrorCatalog;
  readonly records: SyncRecordStore;
  readonly repositories: LocalRepositories;
  readonly git: RemoteGit;
  readonly connectors: ConnectorCatalog;
  readonly notifier: Notifier;
  readonly lock: KeyedLock;
  readonly secrets: WebhookSecrets;
  readonly pushChange: PushChange;
  readonly pushTags: PushTags;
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
        this.#background(name, () => this.#pullTags(mirror, platform));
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
        this.#background(name, () => this.#pullBranch(mirror, platform, branch));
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

  async #pullBranch(mirror: Mirror, platform: Platform, branch: BranchName): Promise<void> {
    const { git, repositories, lock, pushChange, notifier, connectors } = this.#deps;
    const labelOf = labelsFrom(connectors);
    const name = mirror.name;
    const target: RemoteTarget = { mirror: name, platform, remote: mirror.remoteFor(platform) };

    const head = await lock.run(name, async () => {
      const fetched = await git.fetchBranch(target, branch);
      if (fetched.outcome.result !== 'ok' || fetched.commit === null) {
        await notifier.incident({
          mirror: name,
          title: `No se pudo traer ${branch} de ${labelOf(platform)}`,
          detail: fetched.outcome.detail || 'La rama no existe en la plataforma.',
        });
        return null;
      }
      const theirs = fetched.commit;
      // Dos intentos: si un push a Minigit se adelanta, se vuelve a mirar.
      for (let attempt = 0; attempt < 2; attempt++) {
        const ours = await repositories.branchHead(name, branch);
        if (ours === theirs) return ours;
        if (ours !== null && !(await repositories.isAncestor(name, ours, theirs))) {
          // La plataforma va por detrás (se le enviará lo de Minigit) o tiene otra historia (divergencia).
          return ours;
        }
        if (await repositories.advanceBranch(name, branch, theirs, ours)) return theirs;
      }
      return repositories.branchHead(name, branch);
    });
    if (head === null) return;
    // Se envía a todas las plataformas aunque la rama pareciera sincronizada: así una plataforma con otra
    // historia queda marcada como divergencia y las que iban por detrás se ponen al día.
    await pushChange.execute({ mirror: name, branch, commit: head, recheck: true });
  }

  async #pullTags(mirror: Mirror, platform: Platform): Promise<void> {
    const { git, lock, pushTags, notifier, connectors } = this.#deps;
    const name = mirror.name;
    const target: RemoteTarget = { mirror: name, platform, remote: mirror.remoteFor(platform) };
    const fetched = await lock.run(name, () => git.fetchTags(target));
    if (fetched.result !== 'ok') {
      await notifier.incident({
        mirror: name,
        title: `No se pudieron traer las etiquetas de ${labelsFrom(connectors)(platform)}`,
        detail: fetched.detail,
      });
    }
    await pushTags.execute({ mirror: name });
  }
}
