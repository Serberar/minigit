import { DomainError } from '../../domain/errors.ts';
import { SyncRecord } from '../../domain/sync-record.ts';
import { branchName, commitSha, mirrorName } from '../../domain/values.ts';
import type { KeyedLock } from '../keyed-lock.ts';
import type { PushChange, SyncResultView } from '../ports/in/minigit.ts';
import type { Clock } from '../ports/out/clock.ts';
import type { LocalRepositories } from '../ports/out/local-repositories.ts';
import type { ConnectorCatalog } from '../ports/out/connector-catalog.ts';
import type { MirrorCatalog } from '../ports/out/mirror-catalog.ts';
import type { Notifier } from '../ports/out/notifier.ts';
import type { RemoteGit } from '../ports/out/remote-git.ts';
import type { SyncRecordStore } from '../ports/out/sync-record-store.ts';
import { safely } from '../safely.ts';
import { labelsFrom, syncResultView } from '../views.ts';
import { notifyIfUnsynced } from './notify-if-unsynced.ts';

export interface SyncDeps {
  readonly catalog: MirrorCatalog;
  readonly records: SyncRecordStore;
  readonly repositories: LocalRepositories;
  readonly git: RemoteGit;
  readonly connectors: ConnectorCatalog;
  readonly notifier: Notifier;
  readonly clock: Clock;
  // Serializa las operaciones de un mismo espejo.
  readonly lock: KeyedLock;
}

// Replica una rama del repositorio de Minigit en todas las plataformas del espejo a la vez.
// Se envía siempre la punta actual de la rama, no el commit del aviso: si dos avisos llegan desordenados,
// el tardío no hace retroceder nada, y no se puede publicar una rama que Minigit no tiene.
// Si todas van bien, la punta pasa a ser la referencia común. Si no, queda pendiente y se avisa.
export class PushChangeUseCase implements PushChange {
  readonly #deps: SyncDeps;

  constructor(deps: SyncDeps) {
    this.#deps = deps;
  }

  async execute(input: { mirror: string; branch: string; commit: string; recheck?: boolean }): Promise<SyncResultView> {
    const name = mirrorName(input.mirror);
    const branch = branchName(input.branch);
    const commit = commitSha(input.commit);
    const { catalog, records, repositories, git, connectors, notifier, clock, lock } = this.#deps;
    const labelOf = labelsFrom(connectors);

    return lock.run(name, async () => {
      const mirror = await catalog.get(name);
      if (!mirror) throw DomainError.notFound(`No existe el espejo ${name}.`);

      // Sin esto, un commit inventado dejaría la rama pendiente para siempre.
      if (!(await repositories.hasCommit(name, commit))) {
        throw DomainError.validation(`${commit} no es un commit del repositorio de Minigit.`);
      }
      const head = await repositories.branchHead(name, branch);
      if (!head) throw DomainError.validation(`El repositorio de Minigit no tiene la rama ${branch}.`);

      const record = (await records.get(name, branch)) ?? SyncRecord.start(name, branch);
      // Se salta solo si ya está sincronizada con las plataformas que tiene ahora el espejo.
      if (!input.recheck && record.isSyncedAt(head) && record.covers(mirror.platforms)) {
        return syncResultView(record, head, [], true, labelOf);
      }

      const outcomes = await Promise.all(
        mirror.targets.map((t) => {
          const request = { mirror: name, platform: t.platform, remote: t.remote, branch, commit: head };
          return safely(request, () => git.push(request));
        }),
      );
      const next = record.registerPush(head, outcomes, mirror.platforms, clock.now());
      await records.save(next);
      await notifyIfUnsynced(notifier, next, labelOf);
      return syncResultView(next, head, outcomes, false, labelOf);
    });
  }
}
