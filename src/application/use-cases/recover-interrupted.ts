import type { Mirror } from '../../domain/mirror.ts';
import type { RecoverInterrupted } from '../ports/in/minigit.ts';
import type { LocalRepositories } from '../ports/out/local-repositories.ts';
import type { MirrorCatalog } from '../ports/out/mirror-catalog.ts';
import type { SyncRecordStore } from '../ports/out/sync-record-store.ts';

const PARALLEL = 8;

export interface RecoverInterruptedDeps {
  readonly catalog: MirrorCatalog;
  readonly records: SyncRecordStore;
  readonly repositories: LocalRepositories;
}

// Al arrancar se reparan los repositorios de todos los espejos:
// - Se vuelven a escribir su configuración y sus hooks, que llevan la dirección del servidor: si cambió
//   (otro puerto, otra URL), los push volverían a avisar a la antigua. Si el repositorio falta, se crea.
// - No hay ninguna operación en curso: si un repositorio sigue marcado como ocupado, el servidor se paró a
//   mitad (por ejemplo, de una primera migración). Mientras estaba ocupado no admitía push, así que si el
//   espejo aún no tiene estado guardado, lo que haya en su repositorio vino de esa migración a medias:
//   se vacía para poder repetirla. En cualquier caso se quita la marca.
export class RecoverInterruptedUseCase implements RecoverInterrupted {
  readonly #deps: RecoverInterruptedDeps;

  constructor(deps: RecoverInterruptedDeps) {
    this.#deps = deps;
  }

  async execute(): Promise<{ recovered: string[] }> {
    const { catalog, records, repositories } = this.#deps;
    const recovered: string[] = [];
    const repair = async (mirror: Mirror): Promise<void> => {
      if (await repositories.isBusy(mirror.name)) {
        if ((await records.listFor(mirror.name)).length === 0) await repositories.reset(mirror.name);
        await repositories.setBusy(mirror.name, null);
        recovered.push(mirror.name);
      }
      await repositories.provision(mirror.name);
    };
    // Varios a la vez (cada reparación lanza unos pocos procesos de git), sin pasarse.
    const mirrors = await catalog.list();
    for (let i = 0; i < mirrors.length; i += PARALLEL) await Promise.all(mirrors.slice(i, i + PARALLEL).map(repair));
    return { recovered: recovered.sort() };
  }
}
