import { DomainError } from '../../domain/errors.ts';
import type { Mirror } from '../../domain/mirror.ts';
import { platformId, type Platform } from '../../domain/platform.ts';
import { SyncRecord, type PushOutcome } from '../../domain/sync-record.ts';
import { mirrorName, type MirrorName } from '../../domain/values.ts';
import type { MigrateMirror, MigrationView, SyncResultView } from '../ports/in/minigit.ts';
import type { RemoteTarget } from '../ports/out/remote-git.ts';
import { safely } from '../safely.ts';
import { labelsFrom, outcomeView, syncResultView, type LabelOf } from '../views.ts';
import { notifyIfUnsynced } from './notify-if-unsynced.ts';
import type { SyncDeps } from './push-change.ts';

export type MigrateMirrorDeps = SyncDeps;

interface Migration {
  readonly name: MirrorName;
  readonly source: Platform;
  readonly mirror: Mirror;
  readonly labelOf: LabelOf;
  // Un origen sin ninguna rama (repositorio vacío) no es un error: no hay nada que copiar.
  readonly allowEmpty: boolean;
}

const BUSY_REASON = 'se está haciendo la primera migración de este espejo. Vuelve a intentarlo en unos minutos.';

// Primera migración: el repositorio ya existe en una plataforma (el origen).
// Minigit trae todas sus ramas y etiquetas y las envía, sin forzar, al resto de plataformas del espejo.
// Cada rama queda con su referencia común, o pendiente si alguna plataforma no la aceptó.
// Solo se permite en un espejo que aún no ha sincronizado ninguna rama y cuyo repositorio local está vacío.
export class MigrateMirrorUseCase implements MigrateMirror {
  readonly #deps: MigrateMirrorDeps;

  constructor(deps: MigrateMirrorDeps) {
    this.#deps = deps;
  }

  async execute(input: { mirror: string; source: string; allowEmpty?: boolean | undefined }): Promise<MigrationView> {
    const name = mirrorName(input.mirror);
    const source = platformId(input.source);
    const { catalog, records, connectors, lock, repositories } = this.#deps;
    const labelOf = labelsFrom(connectors);

    return lock.run(name, async () => {
      const mirror = await catalog.get(name);
      if (!mirror) throw DomainError.notFound(`No existe el espejo ${name}.`);
      if (!mirror.has(source)) throw DomainError.validation(`El espejo ${name} no usa la plataforma ${source}.`);
      if ((await records.listFor(name)).length > 0) {
        throw DomainError.conflict('La primera migración solo se puede hacer antes de sincronizar ninguna rama.');
      }

      // Mientras dura la migración nadie puede hacer push a Minigit: el repositorio se rellena desde el origen
      // y, si algo falla, se vacía. Un push en medio se perdería.
      await repositories.setBusy(name, BUSY_REASON);
      try {
        return await this.#migrate({ name, source, mirror, labelOf, allowEmpty: input.allowEmpty ?? false });
      } finally {
        await repositories.setBusy(name, null).catch(() => undefined);
      }
    });
  }

  async #migrate(migration: Migration): Promise<MigrationView> {
    const { name, source, mirror, labelOf } = migration;
    const { git, repositories } = this.#deps;

    // Traer el origen sustituye las ramas del repositorio local: solo se hace si está vacío.
    if ((await repositories.listBranches(name)).length > 0) {
      throw DomainError.conflict(
        'El repositorio de Minigit ya tiene ramas que aún no se han replicado. Sincronízalas con un push en lugar de migrar.',
      );
    }

    // Si algo falla antes de guardar el estado de alguna rama, el repositorio local vuelve a quedar vacío.
    // Si no, quedaría con ramas a medias y la migración ya no se podría repetir.
    let saved = false;
    try {
      const origin: RemoteTarget = { mirror: name, platform: source, remote: mirror.remoteFor(source) };
      const fetched = await safely(origin, () => git.fetchAll(origin));
      if (fetched.result !== 'ok') {
        throw DomainError.conflict(`No se pudo traer el repositorio de ${labelOf(source)}: ${fetched.detail}`);
      }
      return await this.#replicate(migration, () => (saved = true));
    } catch (error) {
      if (!saved) {
        await repositories.reset(name).catch(() => undefined);
        // Vaciarlo lo crea de nuevo: sigue ocupado hasta que termine la migración.
        await repositories.setBusy(name, BUSY_REASON).catch(() => undefined);
      }
      throw error;
    }
  }

  async #replicate(migration: Migration, onFirstSave: () => void): Promise<MigrationView> {
    const { name, source, mirror, labelOf } = migration;
    const { records, git, notifier, clock, repositories } = this.#deps;
    const branches = await repositories.listBranches(name);
    if (branches.length === 0) {
      if (migration.allowEmpty) return { mirror: name, source, branches: [], tags: [] };
      throw DomainError.validation(`${labelOf(source)} no tiene ninguna rama que migrar.`);
    }

    // Cada destino recibe sus ramas de una en una; los destinos van en paralelo.
    const destinations = await Promise.all(
      mirror.targets
        .filter((t) => t.platform !== source)
        .map(async (t) => {
          const target: RemoteTarget = { mirror: name, platform: t.platform, remote: t.remote };
          const byBranch = new Map<string, PushOutcome>();
          for (const b of branches) {
            const request = { ...target, branch: b.branch, commit: b.commit };
            byBranch.set(b.branch, await safely(request, () => git.push(request)));
          }
          return { platform: t.platform, byBranch, tags: await safely(target, () => git.pushTags(target)) };
        }),
    );

    const at = clock.now();
    const results: SyncResultView[] = [];
    for (const b of branches) {
      const outcomes = mirror.platforms.map((platform): PushOutcome => {
        if (platform === source) return { platform, result: 'ok', detail: 'Origen de la migración.' };
        const outcome = destinations.find((d) => d.platform === platform)?.byBranch.get(b.branch);
        return outcome ?? { platform, result: 'failed', detail: 'No se envió.' };
      });
      const record = SyncRecord.start(name, b.branch).registerPush(b.commit, outcomes, mirror.platforms, at, 'migration');
      onFirstSave();
      await records.save(record);
      await notifyIfUnsynced(notifier, record, labelOf);
      results.push(syncResultView(record, b.commit, outcomes, false, labelOf));
    }

    return {
      mirror: name,
      source,
      branches: results,
      tags: destinations.map((d) => outcomeView(d.tags, labelOf)),
    };
  }
}
