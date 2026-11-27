import { DomainError } from '../../domain/errors.ts';
import { Mirror } from '../../domain/mirror.ts';
import type { KeyedLock } from '../keyed-lock.ts';
import type { MirrorView, RegisterMirror, TargetInput } from '../ports/in/minigit.ts';
import type { Clock } from '../ports/out/clock.ts';
import type { ConnectorCatalog } from '../ports/out/connector-catalog.ts';
import type { LocalRepositories } from '../ports/out/local-repositories.ts';
import type { MirrorCatalog } from '../ports/out/mirror-catalog.ts';
import { labelsFrom, mirrorView } from '../views.ts';

export interface RegisterMirrorDeps {
  readonly catalog: MirrorCatalog;
  readonly repositories: LocalRepositories;
  readonly connectors: ConnectorCatalog;
  readonly clock: Clock;
  readonly lock: KeyedLock;
}

export class RegisterMirrorUseCase implements RegisterMirror {
  readonly #deps: RegisterMirrorDeps;

  constructor(deps: RegisterMirrorDeps) {
    this.#deps = deps;
  }

  async execute(input: { name: string; targets: readonly TargetInput[] }): Promise<MirrorView> {
    const { catalog, repositories, connectors, clock, lock } = this.#deps;
    const mirror = Mirror.create({ name: input.name, targets: input.targets, createdAt: clock.now() });
    const labelOf = labelsFrom(connectors);
    const known = new Set(connectors.list().map((c) => c.id));

    for (const t of mirror.targets) {
      if (!known.has(t.platform)) throw DomainError.validation(`No hay conector para: ${t.platform}.`);
      if (!connectors.accepts(t.platform, t.remote)) {
        throw DomainError.validation(
          `"${t.remote}" no es una dirección de repositorio de ${labelOf(t.platform)}.`,
        );
      }
    }

    // En serie con cualquier otra operación del mismo espejo, para que dos registros no se pisen.
    return lock.run(mirror.name, async () => {
      if (await catalog.get(mirror.name)) throw DomainError.conflict(`Ya existe un espejo llamado ${mirror.name}.`);
      // Dos espejos escribiendo en el mismo repositorio chocarían entre sí y darían divergencias falsas.
      for (const other of await catalog.list()) {
        const shared = mirror.targets.find((t) => other.usesRepository(t.remote));
        if (shared) throw DomainError.conflict(`El repositorio ${shared.remote} ya lo usa el espejo ${other.name}.`);
      }
      await repositories.provision(mirror.name);
      await catalog.save(mirror);
      return mirrorView(mirror, [], repositories.pushUrl(mirror.name), labelOf);
    });
  }
}
