import type { ListMirrors, MirrorView } from '../ports/in/minigit.ts';
import type { ConnectorCatalog } from '../ports/out/connector-catalog.ts';
import type { LocalRepositories } from '../ports/out/local-repositories.ts';
import type { MirrorCatalog } from '../ports/out/mirror-catalog.ts';
import type { SyncRecordStore } from '../ports/out/sync-record-store.ts';
import { labelsFrom, mirrorView } from '../views.ts';

export interface ListMirrorsDeps {
  readonly catalog: MirrorCatalog;
  readonly records: SyncRecordStore;
  readonly repositories: LocalRepositories;
  readonly connectors: ConnectorCatalog;
}

export class ListMirrorsUseCase implements ListMirrors {
  readonly #deps: ListMirrorsDeps;

  constructor(deps: ListMirrorsDeps) {
    this.#deps = deps;
  }

  async execute(): Promise<MirrorView[]> {
    const { catalog, records, repositories, connectors } = this.#deps;
    const labelOf = labelsFrom(connectors);
    const mirrors = await catalog.list();
    // El listado no lleva el historial de cada rama: con muchas ramas serían megas que nadie mira aquí.
    const views = await Promise.all(
      mirrors.map(async (m) => {
        const local = await repositories.listBranches(m.name);
        const view = mirrorView(m, await records.listFor(m.name), repositories.pushUrl(m.name), labelOf, local);
        return { ...view, branches: view.branches.map((b) => ({ ...b, history: [] })) };
      }),
    );
    return views.sort((a, b) => a.name.localeCompare(b.name));
  }
}
