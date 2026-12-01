import { DomainError } from '../../domain/errors.ts';
import type { Mirror } from '../../domain/mirror.ts';
import { mirrorName } from '../../domain/values.ts';
import type { KeyedLock } from '../keyed-lock.ts';
import type {
  DeleteMirror,
  EditMirror,
  ManageResultView,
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
import { labelsFrom, mirrorView } from '../views.ts';

export interface ManageMirrorDeps {
  readonly catalog: MirrorCatalog;
  readonly records: SyncRecordStore;
  readonly repositories: LocalRepositories;
  readonly connectors: ConnectorCatalog;
  readonly api: PlatformApi;
  readonly lock: KeyedLock;
  readonly pushChange: PushChange;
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
    const { after } = await deps.lock.run(name, async () => {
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

    return { mirror: await view(deps, after), branches, notes };
  }
}

// Cambia el nombre de un espejo: su repositorio, su estado y sus hooks. Mientras tanto, el repositorio no admite push.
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
        await deps.catalog.save(renamed);
        await deps.catalog.remove(from);
        await deps.repositories.setBusy(to, null);
        return renamed;
      }),
    );

    const notes = [`La dirección para hacer push ha cambiado: git remote set-url minigit ${deps.repositories.pushUrl(to)}`];
    return { mirror: await view(deps, renamed), branches: [], notes };
  }
}

// Borra un espejo de Minigit: repositorio local y estado. Los repositorios de las plataformas no se tocan
// (siguen teniendo todo).
export class DeleteMirrorUseCase implements DeleteMirror {
  readonly #deps: ManageMirrorDeps;

  constructor(deps: ManageMirrorDeps) {
    this.#deps = deps;
  }

  async execute(input: { mirror: string; confirm: string }): Promise<{ deleted: string; notes: string[] }> {
    const deps = this.#deps;
    const name = mirrorName(input.mirror);
    if (input.confirm.trim().toLowerCase() !== name) {
      throw DomainError.validation('Para borrar el espejo, escribe su nombre como confirmación.');
    }
    return deps.lock.run(name, async () => {
      const mirror = await deps.catalog.get(name);
      if (!mirror) throw DomainError.notFound(`No existe el espejo ${name}.`);
      await deps.repositories.setBusy(name, 'este espejo se está borrando.');
      await deps.catalog.remove(name);
      await deps.records.removeFor(name);
      await deps.repositories.remove(name);
      return { deleted: name, notes: ['Los repositorios de las plataformas siguen intactos.'] };
    });
  }
}
