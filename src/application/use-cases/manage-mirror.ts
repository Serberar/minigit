import { DomainError } from '../../domain/errors.ts';
import type { Mirror, Target } from '../../domain/mirror.ts';
import { mirrorName, plainText, type MirrorName } from '../../domain/values.ts';
import type { KeyedLock } from '../keyed-lock.ts';
import type {
  DeleteMirror,
  EditMirror,
  ManageResultView,
  OutcomeView,
  PushChange,
  RenameMirror,
  SyncResultView,
  TargetInput,
} from '../ports/in/minigit.ts';
import type { ConnectorCatalog } from '../ports/out/connector-catalog.ts';
import type { LocalRepositories } from '../ports/out/local-repositories.ts';
import type { MirrorCatalog } from '../ports/out/mirror-catalog.ts';
import type { PlatformApi } from '../ports/out/platform-api.ts';
import type { SyncRecordStore } from '../ports/out/sync-record-store.ts';
import type { WebhookSecrets } from '../ports/out/webhook-secrets.ts';
import { labelsFrom, mirrorView, type LabelOf } from '../views.ts';
import { publicBaseUrl } from './configure-webhooks.ts';

export interface ManageMirrorDeps {
  readonly catalog: MirrorCatalog;
  readonly records: SyncRecordStore;
  readonly repositories: LocalRepositories;
  readonly connectors: ConnectorCatalog;
  readonly secrets: WebhookSecrets;
  readonly api: PlatformApi;
  readonly lock: KeyedLock;
  readonly pushChange: PushChange;
  readonly baseUrl: string;
}

const NO_PUBLIC_URL = 'Sin dirección pública (MINIGIT_PUBLIC_URL) no se han tocado los webhooks de las plataformas.';

// Webhooks de las plataformas al cambiar un espejo: solo si Minigit tiene dirección pública y la plataforma
// tiene API. Cada plataforma por separado: un fallo no impide el resto, y se informa.
class Webhooks {
  readonly #deps: ManageMirrorDeps;
  readonly #labelOf: LabelOf;

  constructor(deps: ManageMirrorDeps) {
    this.#deps = deps;
    this.#labelOf = labelsFrom(deps.connectors);
  }

  get available(): boolean {
    return publicBaseUrl(this.#deps.baseUrl);
  }

  url(name: MirrorName, platform: string): string {
    return `${this.#deps.baseUrl}/webhooks/${name}/${platform}`;
  }

  async ensure(name: MirrorName, targets: readonly Target[]): Promise<OutcomeView[]> {
    return this.#each(targets, async (t) => {
      const done = await this.#deps.api.ensureWebhook(t.platform, {
        remote: t.remote,
        url: this.url(name, t.platform),
        secret: await this.#deps.secrets.secretFor(name, t.platform),
      });
      return done === 'created' ? 'Webhook creado.' : 'Webhook actualizado.';
    });
  }

  async remove(name: MirrorName, targets: readonly Target[]): Promise<OutcomeView[]> {
    return this.#each(targets, async (t) => {
      const done = await this.#deps.api.removeWebhook(t.platform, { remote: t.remote, url: this.url(name, t.platform) });
      return done === 'removed' ? 'Webhook quitado.' : 'No tenía webhook.';
    });
  }

  async #each(targets: readonly Target[], work: (t: Target) => Promise<string>): Promise<OutcomeView[]> {
    if (!this.available) return [];
    return Promise.all(
      targets.map(async (t): Promise<OutcomeView> => {
        const label = this.#labelOf(t.platform);
        if (!this.#deps.api.canAutomate(t.platform)) {
          return { platform: t.platform, label, result: 'failed', detail: `Sin token de ${label}: hazlo a mano en la plataforma.` };
        }
        try {
          return { platform: t.platform, label, result: 'ok', detail: await work(t) };
        } catch (error) {
          return { platform: t.platform, label, result: 'failed', detail: plainText(error instanceof Error ? error.message : String(error)) };
        }
      }),
    );
  }
}

function checkTargets(deps: ManageMirrorDeps, mirror: Mirror, others: readonly Mirror[]): void {
  const labelOf = labelsFrom(deps.connectors);
  const known = new Set(deps.connectors.list().map((c) => c.id));
  for (const t of mirror.targets) {
    if (!known.has(t.platform)) throw DomainError.validation(`No hay conector para: ${t.platform}.`);
    if (!deps.connectors.accepts(t.platform, t.remote)) {
      throw DomainError.validation(`"${t.remote}" no es una dirección de repositorio de ${labelOf(t.platform)}.`);
    }
    const shared = others.find((o) => o.name !== mirror.name && o.usesRepository(t.remote));
    if (shared) throw DomainError.conflict(`El repositorio ${t.remote} ya lo usa el espejo ${shared.name}.`);
  }
}

async function view(deps: ManageMirrorDeps, mirror: Mirror) {
  const local = await deps.repositories.listBranches(mirror.name);
  return mirrorView(mirror, await deps.records.listFor(mirror.name), deps.repositories.pushUrl(mirror.name), labelsFrom(deps.connectors), local);
}

const sameTarget = (a: Mirror, t: Target): boolean => a.has(t.platform) && a.remoteFor(t.platform) === t.remote;

// Cambia las plataformas de un espejo. Después reenvía cada rama a todas las plataformas actuales: las
// nuevas o cambiadas reciben el contenido, y el estado deja de contar con las que se quitaron.
export class EditMirrorUseCase implements EditMirror {
  readonly #deps: ManageMirrorDeps;

  constructor(deps: ManageMirrorDeps) {
    this.#deps = deps;
  }

  async execute(input: { mirror: string; targets: readonly TargetInput[] }): Promise<ManageResultView> {
    const deps = this.#deps;
    const name = mirrorName(input.mirror);
    const { before, after } = await deps.lock.run(name, async () => {
      const before = await deps.catalog.get(name);
      if (!before) throw DomainError.notFound(`No existe el espejo ${name}.`);
      const after = before.withTargets(input.targets);
      checkTargets(deps, after, await deps.catalog.list());
      await deps.catalog.save(after);
      return { before, after };
    });

    const branches: SyncResultView[] = [];
    const notes: string[] = [];
    for (const local of await deps.repositories.listBranches(name)) {
      try {
        branches.push(await deps.pushChange.execute({ mirror: name, branch: local.branch, commit: local.commit, recheck: true }));
      } catch (error) {
        notes.push(`${local.branch}: ${(error as Error).message}`);
      }
    }

    const hooks = new Webhooks(deps);
    const removed = before.targets.filter((t) => !sameTarget(after, t));
    const added = after.targets.filter((t) => !sameTarget(before, t));
    const webhooks = [...(await hooks.remove(name, removed)), ...(await hooks.ensure(name, added))];
    if (!hooks.available && (removed.length || added.length)) notes.push(NO_PUBLIC_URL);
    return { mirror: await view(deps, after), branches, webhooks, notes };
  }
}

// Cambia el nombre de un espejo: su repositorio, su estado, sus secretos y sus hooks, y los webhooks de las
// plataformas pasan a la dirección nueva. Mientras tanto, el repositorio no admite push.
export class RenameMirrorUseCase implements RenameMirror {
  readonly #deps: ManageMirrorDeps;

  constructor(deps: ManageMirrorDeps) {
    this.#deps = deps;
  }

  async execute(input: { mirror: string; name: string }): Promise<ManageResultView> {
    const deps = this.#deps;
    const from = mirrorName(input.mirror);
    const to = mirrorName(input.name);
    if (from === to) throw DomainError.validation('El nombre nuevo es el mismo que el actual.');

    // Los dos nombres, siempre en el mismo orden: dos cambios cruzados no se quedan esperando el uno al otro.
    const [first, second] = [from, to].sort();
    const renamed = await deps.lock.run(first!, () =>
      deps.lock.run(second!, async () => {
        const mirror = await deps.catalog.get(from);
        if (!mirror) throw DomainError.notFound(`No existe el espejo ${from}.`);
        if (await deps.catalog.get(to)) throw DomainError.conflict(`Ya existe un espejo llamado ${to}.`);
        const renamed = mirror.renamed(to);

        await deps.repositories.setBusy(from, 'se está cambiando el nombre de este espejo. Vuelve a intentarlo en unos segundos.');
        try {
          await deps.repositories.rename(from, to);
        } catch (error) {
          await deps.repositories.setBusy(from, null).catch(() => undefined);
          throw error;
        }
        await deps.repositories.provision(to);
        for (const record of await deps.records.listFor(from)) await deps.records.save(record.movedTo(to));
        await deps.records.removeFor(from);
        await deps.secrets.rename(from, to);
        await deps.catalog.save(renamed);
        await deps.catalog.remove(from);
        await deps.repositories.setBusy(to, null);
        return renamed;
      }),
    );

    const hooks = new Webhooks(deps);
    const webhooks = [...(await hooks.remove(from, renamed.targets)), ...(await hooks.ensure(to, renamed.targets))];
    const notes = [`La dirección para hacer push ha cambiado: git remote set-url minigit ${deps.repositories.pushUrl(to)}`];
    if (!hooks.available) notes.push(NO_PUBLIC_URL);
    return { mirror: await view(deps, renamed), branches: [], webhooks, notes };
  }
}

// Borra un espejo de Minigit: repositorio local, estado y secretos. Los repositorios de las plataformas no se
// tocan (siguen teniendo todo); sus webhooks hacia Minigit se quitan.
export class DeleteMirrorUseCase implements DeleteMirror {
  readonly #deps: ManageMirrorDeps;

  constructor(deps: ManageMirrorDeps) {
    this.#deps = deps;
  }

  async execute(input: { mirror: string; confirm: string }): Promise<{ deleted: string; webhooks: OutcomeView[]; notes: string[] }> {
    const deps = this.#deps;
    const name = mirrorName(input.mirror);
    if (input.confirm.trim().toLowerCase() !== name) {
      throw DomainError.validation('Para borrar el espejo, escribe su nombre como confirmación.');
    }
    return deps.lock.run(name, async () => {
      const mirror = await deps.catalog.get(name);
      if (!mirror) throw DomainError.notFound(`No existe el espejo ${name}.`);
      await deps.repositories.setBusy(name, 'este espejo se está borrando.');
      const hooks = new Webhooks(deps);
      const webhooks = await hooks.remove(name, mirror.targets);
      await deps.catalog.remove(name);
      await deps.records.removeFor(name);
      await deps.secrets.forget(name);
      await deps.repositories.remove(name);
      const notes = ['Los repositorios de las plataformas siguen intactos.'];
      if (!hooks.available) notes.push(NO_PUBLIC_URL);
      return { deleted: name, webhooks, notes };
    });
  }
}
