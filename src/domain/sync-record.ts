import { DomainError } from './errors.ts';
import { platformId, type Platform } from './platform.ts';
import {
  branchName,
  commitSha,
  mirrorName,
  type BranchName,
  type CommitSha,
  type MirrorName,
} from './values.ts';

// new: la rama aún no se ha replicado nunca (estado previo al primer push, no se guarda).
// in_sync: las dos plataformas tienen el commit de referencia.
// pending: alguna plataforma falló (red, permisos...) y el cambio espera.
// diverged: alguna plataforma rechazó el cambio porque tiene commits que Minigit no tiene.
export type SyncStatus = 'new' | 'in_sync' | 'pending' | 'diverged';

// ok: replicado. rejected: la plataforma tiene otra historia (no es fast-forward). failed: cualquier otro error.
export type PushResult = 'ok' | 'rejected' | 'failed';

export interface PushOutcome {
  readonly platform: Platform;
  readonly result: PushResult;
  readonly detail: string;
}

export interface PendingChange {
  readonly commit: CommitSha;
  readonly failed: readonly Platform[];
  readonly outcomes: readonly PushOutcome[];
  // Solo tras una resolución: dónde estaba la rama en cada plataforma que falló cuando se confirmó (null: no
  // existía). El reintento sustituye la rama solo si sigue ahí; si alguien la cambió, no se pierde nada nuevo.
  readonly leases?: Readonly<Record<string, CommitSha | null>>;
}

// migration: la primera migración, que copia un repositorio existente al resto de plataformas.
// resolution: una divergencia resuelta a mano, quedándose con una de las versiones.
export type SyncEventKind = 'push' | 'retry' | 'migration' | 'resolution';

export interface SyncEvent {
  readonly at: Date;
  readonly kind: SyncEventKind;
  readonly commit: CommitSha;
  readonly status: SyncStatus;
  readonly outcomes: readonly PushOutcome[];
}

export interface SyncRecordSnapshot {
  readonly mirror: string;
  readonly branch: string;
  readonly base: string | null;
  readonly status: SyncStatus;
  readonly pending: { commit: string; failed: Platform[]; outcomes: PushOutcome[]; leases?: Record<string, string | null> } | null;
  readonly history: { at: string; kind: SyncEventKind; commit: string; status: SyncStatus; outcomes: PushOutcome[] }[];
}

export const HISTORY_LIMIT = 50;

// Espera entre reintentos automáticos de un cambio pendiente: crece con cada intento y luego queda en una hora.
export const RETRY_DELAYS_MS = [1, 2, 5, 15, 30, 60].map((minutes) => minutes * 60 * 1000);

const RESULTS: readonly PushResult[] = ['ok', 'rejected', 'failed'];
const STATUSES: readonly SyncStatus[] = ['new', 'in_sync', 'pending', 'diverged'];
const KINDS: readonly SyncEventKind[] = ['push', 'retry', 'migration', 'resolution'];

interface SyncRecordProps {
  readonly mirror: MirrorName;
  readonly branch: BranchName;
  readonly base: CommitSha | null;
  readonly status: SyncStatus;
  readonly pending: PendingChange | null;
  readonly history: readonly SyncEvent[];
}

// Estado de sincronización de una rama de un espejo. Inmutable: cada operación devuelve uno nuevo.
// Regla: ninguna plataforma gana. `base` es el último commit que está en las dos; nunca se fuerza nada.
export class SyncRecord {
  readonly mirror: MirrorName;
  readonly branch: BranchName;
  readonly base: CommitSha | null;
  readonly status: SyncStatus;
  readonly pending: PendingChange | null;
  readonly history: readonly SyncEvent[];

  private constructor(props: SyncRecordProps) {
    this.mirror = props.mirror;
    this.branch = props.branch;
    this.base = props.base;
    this.status = props.status;
    this.pending = props.pending;
    this.history = props.history;
    Object.freeze(this);
  }

  static start(mirror: MirrorName, branch: BranchName): SyncRecord {
    return new SyncRecord({ mirror, branch, base: null, status: 'new', pending: null, history: [] });
  }

  // Evita replicar dos veces el mismo commit (base de la protección contra bucles).
  isSyncedAt(commit: CommitSha): boolean {
    return this.status === 'in_sync' && this.base === commit;
  }

  // `expected` son las plataformas del espejo: tiene que haber un resultado de cada una.
  registerPush(
    commit: CommitSha,
    outcomes: readonly PushOutcome[],
    expected: readonly Platform[],
    at: Date,
    kind: Exclude<SyncEventKind, 'retry'> = 'push',
  ): SyncRecord {
    if (expected.length === 0) throw DomainError.validation('No hay plataformas a las que replicar.');
    assertCovers(outcomes, expected);
    return this.#settle(commit, outcomes, kind, at);
  }

  // Una divergencia resuelta a mano: `leases` es dónde estaba la rama en cada plataforma al confirmarla.
  registerResolution(
    commit: CommitSha,
    outcomes: readonly PushOutcome[],
    expected: readonly Platform[],
    at: Date,
    leases: Readonly<Record<string, CommitSha | null>>,
  ): SyncRecord {
    if (expected.length === 0) throw DomainError.validation('No hay plataformas a las que replicar.');
    assertCovers(outcomes, expected);
    return this.#settle(commit, outcomes, 'resolution', at, leases);
  }

  platformsToRetry(): readonly Platform[] {
    if (!this.pending) throw DomainError.conflict(`La rama ${this.branch} no tiene ningún cambio pendiente.`);
    return this.pending.failed;
  }

  // Solo se reintenta en las plataformas que fallaron; las que fueron bien conservan su resultado.
  registerRetry(outcomes: readonly PushOutcome[], at: Date): SyncRecord {
    const pending = this.pending;
    if (!pending) throw DomainError.conflict(`La rama ${this.branch} no tiene ningún cambio pendiente.`);
    assertCovers(outcomes, pending.failed);
    const merged = pending.outcomes.map((previous) => outcomes.find((o) => o.platform === previous.platform) ?? previous);
    return this.#settle(pending.commit, merged, 'retry', at, pending.leases);
  }

  #settle(
    commit: CommitSha,
    outcomes: readonly PushOutcome[],
    kind: SyncEventKind,
    at: Date,
    leases?: Readonly<Record<string, CommitSha | null>>,
  ): SyncRecord {
    const failed = outcomes.filter((o) => o.result !== 'ok').map((o) => o.platform);
    const status: SyncStatus =
      failed.length === 0 ? 'in_sync' : outcomes.some((o) => o.result === 'rejected') ? 'diverged' : 'pending';
    const event: SyncEvent = { at, kind, commit, status, outcomes: [...outcomes] };
    return new SyncRecord({
      mirror: this.mirror,
      branch: this.branch,
      base: status === 'in_sync' ? commit : this.base,
      status,
      pending: status === 'in_sync' ? null : { commit, failed, outcomes: [...outcomes], ...keptLeases(leases, failed) },
      history: [event, ...this.history].slice(0, HISTORY_LIMIT),
    });
  }

  // Intentos seguidos que lleva el cambio pendiente sin lograrse (0 si no hay nada pendiente).
  retryAttempts(): number {
    if (this.status !== 'pending' || !this.pending) return 0;
    let attempts = 0;
    for (const event of this.history) {
      if (event.status !== 'pending' || event.commit !== this.pending.commit) break;
      attempts += 1;
    }
    return attempts;
  }

  // Si toca reintentar ya un cambio pendiente. Una divergencia no se reintenta sola: necesita una decisión.
  retryDue(now: Date): boolean {
    const attempts = this.retryAttempts();
    const last = this.history[0]?.at;
    if (attempts === 0 || !last) return false;
    const delay = RETRY_DELAYS_MS[Math.min(attempts - 1, RETRY_DELAYS_MS.length - 1)]!;
    return now.getTime() - last.getTime() >= delay;
  }

  // Si el último resultado registrado es justo de estas plataformas. Si no (se añadió, quitó o cambió una),
  // la rama hay que volver a enviarla aunque parezca sincronizada.
  covers(platforms: readonly Platform[]): boolean {
    const last = this.pending?.outcomes ?? this.history[0]?.outcomes;
    if (!last) return false;
    const known = new Set(last.map((o) => o.platform as string));
    return known.size === platforms.length && platforms.every((p) => known.has(p));
  }

  // La misma rama en un espejo renombrado.
  movedTo(mirror: MirrorName): SyncRecord {
    return new SyncRecord({
      mirror,
      branch: this.branch,
      base: this.base,
      status: this.status,
      pending: this.pending,
      history: this.history,
    });
  }

  toSnapshot(): SyncRecordSnapshot {
    return {
      mirror: this.mirror,
      branch: this.branch,
      base: this.base,
      status: this.status,
      pending: this.pending
        ? {
            commit: this.pending.commit,
            failed: [...this.pending.failed],
            outcomes: this.pending.outcomes.map(copyOutcome),
            ...(this.pending.leases ? { leases: { ...this.pending.leases } } : {}),
          }
        : null,
      history: this.history.map((e) => ({
        at: e.at.toISOString(),
        kind: e.kind,
        commit: e.commit,
        status: e.status,
        outcomes: e.outcomes.map(copyOutcome),
      })),
    };
  }

  static restore(s: SyncRecordSnapshot): SyncRecord {
    if (!STATUSES.includes(s.status)) throw DomainError.validation(`Estado desconocido: ${String(s.status)}`);
    return new SyncRecord({
      mirror: mirrorName(s.mirror),
      branch: branchName(s.branch),
      base: s.base === null ? null : commitSha(s.base),
      status: s.status,
      pending: s.pending
        ? {
            commit: commitSha(s.pending.commit),
            failed: s.pending.failed.map(restorePlatform),
            outcomes: s.pending.outcomes.map(restoreOutcome),
            ...keptLeases(restoreLeases(s.pending.leases), s.pending.failed.map(restorePlatform)),
          }
        : null,
      history: s.history.map((e) => ({
        at: new Date(e.at),
        kind: KINDS.includes(e.kind) ? e.kind : 'push',
        commit: commitSha(e.commit),
        status: STATUSES.includes(e.status) ? e.status : 'pending',
        outcomes: e.outcomes.map(restoreOutcome),
      })),
    });
  }
}

function assertCovers(outcomes: readonly PushOutcome[], expected: readonly Platform[]): void {
  const got = outcomes.map((o) => o.platform);
  const complete = got.length === expected.length && expected.every((p) => got.includes(p));
  if (!complete) {
    throw DomainError.validation(`Se esperaban resultados de ${expected.join(', ')} y llegaron de ${got.join(', ') || 'ninguna'}.`);
  }
}

// Solo se guardan los de las plataformas que siguen pendientes.
function keptLeases(
  leases: Readonly<Record<string, CommitSha | null>> | undefined,
  failed: readonly Platform[],
): { leases?: Readonly<Record<string, CommitSha | null>> } {
  if (!leases) return {};
  const kept: Record<string, CommitSha | null> = {};
  for (const p of failed) if (p in leases) kept[p] = leases[p] ?? null;
  return Object.keys(kept).length > 0 ? { leases: Object.freeze(kept) } : {};
}

function restoreLeases(raw: unknown): Record<string, CommitSha | null> | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined;
  const out: Record<string, CommitSha | null> = {};
  for (const [p, c] of Object.entries(raw)) out[restorePlatform(p)] = c === null ? null : commitSha(String(c));
  return out;
}

function copyOutcome(o: PushOutcome): PushOutcome {
  return { platform: o.platform, result: o.result, detail: o.detail };
}

function restorePlatform(value: unknown): Platform {
  return platformId(String(value));
}

function restoreOutcome(o: PushOutcome): PushOutcome {
  if (!RESULTS.includes(o.result)) throw DomainError.validation(`Resultado desconocido: ${String(o.result)}`);
  return { platform: restorePlatform(o.platform), result: o.result, detail: String(o.detail ?? '') };
}
