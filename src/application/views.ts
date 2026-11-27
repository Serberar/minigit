import type { Mirror } from '../domain/mirror.ts';
import type { Platform } from '../domain/platform.ts';
import type { LocalBranch } from './ports/out/local-repositories.ts';
import type { PushOutcome, SyncRecord } from '../domain/sync-record.ts';
import type { BranchView, MirrorView, OutcomeView, SyncResultView } from './ports/in/minigit.ts';
import type { ConnectorCatalog } from './ports/out/connector-catalog.ts';

// Traduce entidades del dominio a los datos planos del puerto de entrada.

export type LabelOf = (platform: string) => string;

// Nombre visible de cada plataforma según su conector; si el conector ya no existe, su identificador.
export function labelsFrom(connectors: ConnectorCatalog): LabelOf {
  return (platform) => connectors.list().find((c) => c.id === platform)?.label ?? platform;
}

export function outcomeView(o: PushOutcome, labelOf: LabelOf): OutcomeView {
  return { platform: o.platform, label: labelOf(o.platform), result: o.result, detail: o.detail };
}

export function branchView(r: SyncRecord, labelOf: LabelOf, head: string | null = null, platforms?: readonly Platform[]): BranchView {
  const stale = platforms !== undefined && !r.covers(platforms);
  return {
    head,
    outdated: head !== null && (stale || (head !== r.base && head !== r.pending?.commit)),
    branch: r.branch,
    status: r.status,
    base: r.base,
    pending: r.pending
      ? {
          commit: r.pending.commit,
          failed: [...r.pending.failed],
          outcomes: r.pending.outcomes.map((o) => outcomeView(o, labelOf)),
        }
      : null,
    history: r.history.map((e) => ({
      at: e.at.toISOString(),
      kind: e.kind,
      commit: e.commit,
      status: e.status,
      outcomes: e.outcomes.map((o) => outcomeView(o, labelOf)),
    })),
  };
}

// `local` son las ramas del repositorio de Minigit: las que no tienen estado aparecen como nuevas y sin replicar.
export function mirrorView(
  mirror: Mirror,
  records: readonly SyncRecord[],
  pushUrl: string,
  labelOf: LabelOf,
  local: readonly LocalBranch[] = [],
): MirrorView {
  const heads = new Map(local.map((b) => [b.branch as string, b.commit as string]));
  const tracked = new Set(records.map((r) => r.branch as string));
  const untracked: BranchView[] = local
    .filter((b) => !tracked.has(b.branch))
    .map((b) => ({ branch: b.branch, status: 'new', base: null, pending: null, history: [], head: b.commit, outdated: true }));
  return {
    name: mirror.name,
    targets: mirror.targets.map((t) => ({ platform: t.platform, label: labelOf(t.platform), remote: t.remote })),
    pushUrl,
    createdAt: mirror.createdAt.toISOString(),
    branches: [...records.map((r) => branchView(r, labelOf, heads.get(r.branch) ?? null, mirror.platforms)), ...untracked].sort((a, b) =>
      a.branch.localeCompare(b.branch),
    ),
  };
}

export function syncResultView(
  record: SyncRecord,
  commit: string,
  outcomes: readonly PushOutcome[],
  skipped: boolean,
  labelOf: LabelOf,
): SyncResultView {
  return {
    mirror: record.mirror,
    branch: record.branch,
    commit,
    skipped,
    status: record.status,
    base: record.base,
    outcomes: outcomes.map((o) => outcomeView(o, labelOf)),
  };
}
