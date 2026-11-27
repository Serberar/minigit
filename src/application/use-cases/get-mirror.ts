import { DomainError } from '../../domain/errors.ts';
import { mirrorName } from '../../domain/values.ts';
import type { GetMirror, MirrorView } from '../ports/in/minigit.ts';
import type { ConnectorCatalog } from '../ports/out/connector-catalog.ts';
import type { LocalRepositories } from '../ports/out/local-repositories.ts';
import type { MirrorCatalog } from '../ports/out/mirror-catalog.ts';
import type { SyncRecordStore } from '../ports/out/sync-record-store.ts';
import { labelsFrom, mirrorView } from '../views.ts';

export interface GetMirrorDeps {
  readonly catalog: MirrorCatalog;
  readonly records: SyncRecordStore;
  readonly repositories: LocalRepositories;
  readonly connectors: ConnectorCatalog;
}

export class GetMirrorUseCase implements GetMirror {
  readonly #deps: GetMirrorDeps;

  constructor(deps: GetMirrorDeps) {
    this.#deps = deps;
  }

  async execute(input: { name: string }): Promise<MirrorView> {
    const { catalog, records, repositories, connectors } = this.#deps;
    const name = mirrorName(input.name);
    const mirror = await catalog.get(name);
    if (!mirror) throw DomainError.notFound(`No existe el espejo ${name}.`);
    const local = await repositories.listBranches(name);
    return mirrorView(mirror, await records.listFor(name), repositories.pushUrl(name), labelsFrom(connectors), local);
  }
}
