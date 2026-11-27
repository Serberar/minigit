import { DomainError } from '../../domain/errors.ts';
import { branchName, mirrorName } from '../../domain/values.ts';
import type { RetryPending, SyncResultView } from '../ports/in/minigit.ts';
import { safely } from '../safely.ts';
import { labelsFrom, syncResultView } from '../views.ts';
import { notifyIfUnsynced } from './notify-if-unsynced.ts';
import type { SyncDeps } from './push-change.ts';

// Vuelve a enviar el cambio pendiente solo a las plataformas que fallaron.
export class RetryPendingUseCase implements RetryPending {
  readonly #deps: SyncDeps;

  constructor(deps: SyncDeps) {
    this.#deps = deps;
  }

  async execute(input: { mirror: string; branch: string }): Promise<SyncResultView> {
    const name = mirrorName(input.mirror);
    const branch = branchName(input.branch);
    const { catalog, records, git, connectors, notifier, clock, lock } = this.#deps;
    const labelOf = labelsFrom(connectors);

    return lock.run(name, async () => {
      const mirror = await catalog.get(name);
      if (!mirror) throw DomainError.notFound(`No existe el espejo ${name}.`);
      const record = await records.get(name, branch);
      if (!record?.pending) throw DomainError.conflict(`La rama ${branch} no tiene ningún cambio pendiente.`);

      const commit = record.pending.commit;
      const outcomes = await Promise.all(
        record.platformsToRetry().map((platform) => {
          const request = { mirror: name, platform, remote: mirror.remoteFor(platform), branch, commit };
          return safely(request, () => git.push(request));
        }),
      );
      const next = record.registerRetry(outcomes, clock.now());
      await records.save(next);
      await notifyIfUnsynced(notifier, next, labelOf);
      return syncResultView(next, commit, outcomes, false, labelOf);
    });
  }
}
