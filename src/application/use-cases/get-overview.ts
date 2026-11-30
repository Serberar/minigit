import type { AttentionView, GetOverview, ListMirrors, OverviewView, Reconcile, RecentEventView } from '../ports/in/minigit.ts';
import type { ConnectorCatalog } from '../ports/out/connector-catalog.ts';
import type { MirrorCatalog } from '../ports/out/mirror-catalog.ts';
import type { SyncRecordStore } from '../ports/out/sync-record-store.ts';
import { labelsFrom } from '../views.ts';

export interface GetOverviewDeps {
  readonly listMirrors: ListMirrors;
  readonly catalog: MirrorCatalog;
  readonly records: SyncRecordStore;
  readonly connectors: ConnectorCatalog;
  readonly reconcile: Reconcile;
}

const RECENT = 25;
const ORDER = { diverged: 0, pending: 1, new: 2, in_sync: 3 } as const;

// Resumen de todos los espejos para el panel: cuántas ramas hay en cada estado, cuáles necesitan atención,
// los últimos movimientos y la última puesta al día.
export class GetOverviewUseCase implements GetOverview {
  readonly #deps: GetOverviewDeps;

  constructor(deps: GetOverviewDeps) {
    this.#deps = deps;
  }

  async execute(): Promise<OverviewView> {
    const { listMirrors, catalog, records, connectors, reconcile } = this.#deps;
    const labelOf = labelsFrom(connectors);
    const mirrors = await listMirrors.execute();
    const branches = { in_sync: 0, pending: 0, diverged: 0, outdated: 0 };
    const attention: AttentionView[] = [];
    for (const m of mirrors) {
      for (const b of m.branches) {
        if (b.status === 'in_sync' || b.status === 'pending' || b.status === 'diverged') branches[b.status] += 1;
        if (b.outdated) branches.outdated += 1;
        if (b.status === 'pending' || b.status === 'diverged' || b.outdated) {
          attention.push({
            mirror: m.name,
            branch: b.branch,
            status: b.status,
            outdated: b.outdated,
            commit: b.pending?.commit ?? b.head,
            failed: (b.pending?.outcomes ?? []).filter((o) => o.result !== 'ok').map((o) => o.label),
            since: null,
          });
        }
      }
    }

    // El listado no trae el historial: los movimientos salen del estado guardado de cada rama.
    const recent: RecentEventView[] = [];
    for (const mirror of await catalog.list()) {
      for (const record of await records.listFor(mirror.name)) {
        const last = record.history[0];
        const item = attention.find((a) => a.mirror === mirror.name && a.branch === record.branch);
        if (item && last) Object.assign(item, { since: last.at.toISOString() });
        for (const e of record.history.slice(0, RECENT)) {
          recent.push({
            mirror: mirror.name,
            branch: record.branch,
            at: e.at.toISOString(),
            kind: e.kind,
            commit: e.commit,
            status: e.status,
            outcomes: e.outcomes.map((o) => ({ platform: o.platform, label: labelOf(o.platform), result: o.result, detail: o.detail })),
          });
        }
      }
    }
    recent.sort((a, b) => b.at.localeCompare(a.at));
    attention.sort((a, b) => ORDER[a.status] - ORDER[b.status] || a.mirror.localeCompare(b.mirror) || a.branch.localeCompare(b.branch));

    const list = connectors.list();
    return {
      mirrors: mirrors.length,
      branches,
      attention,
      recent: recent.slice(0, RECENT),
      reconcile: reconcile.lastRun(),
      connectors: { total: list.length, configured: list.filter((c) => c.configured).length },
    };
  }
}
