import { DomainError } from '../../domain/errors.ts';
import { mirrorName } from '../../domain/values.ts';
import type { PushChange, SyncMirror, SyncMirrorView, SyncResultView } from '../ports/in/minigit.ts';
import type { LocalRepositories } from '../ports/out/local-repositories.ts';
import type { MirrorCatalog } from '../ports/out/mirror-catalog.ts';
import type { SyncRecordStore } from '../ports/out/sync-record-store.ts';

export interface SyncMirrorDeps {
  readonly catalog: MirrorCatalog;
  readonly records: SyncRecordStore;
  readonly repositories: LocalRepositories;
  readonly pushChange: PushChange;
}

// Replica las ramas del espejo cuya punta en Minigit aún no se ha intentado replicar: lo que llegó mientras
// el servidor estaba parado o su aviso se perdió. Cada rama se replica como un push normal.
export class SyncMirrorUseCase implements SyncMirror {
  readonly #deps: SyncMirrorDeps;

  constructor(deps: SyncMirrorDeps) {
    this.#deps = deps;
  }

  async execute(input: { mirror: string }): Promise<SyncMirrorView> {
    const name = mirrorName(input.mirror);
    const { catalog, records, repositories, pushChange } = this.#deps;
    const mirror = await catalog.get(name);
    if (!mirror) throw DomainError.notFound(`No existe el espejo ${name}.`);

    const known = new Map((await records.listFor(name)).map((r) => [r.branch as string, r]));
    const branches: SyncResultView[] = [];
    const errors: { branch: string; error: string }[] = [];
    for (const local of await repositories.listBranches(name)) {
      const record = known.get(local.branch);
      const tried = record && record.covers(mirror.platforms) && (record.base === local.commit || record.pending?.commit === local.commit);
      if (tried) continue;
      try {
        branches.push(await pushChange.execute({ mirror: name, branch: local.branch, commit: local.commit }));
      } catch (error) {
        errors.push({ branch: local.branch, error: error instanceof Error ? error.message : String(error) });
      }
    }
    return { mirror: name, branches, errors };
  }
}
