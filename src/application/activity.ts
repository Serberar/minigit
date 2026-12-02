import { DomainError } from '../domain/errors.ts';
import { mirrorName, plainText } from '../domain/values.ts';
import type { ActivityItemView, ActivityView, ListActivity, Minigit, OutcomeView } from './ports/in/minigit.ts';
import type { ActivityEntry, ActivityKind, ActivityLog } from './ports/out/activity-log.ts';
import type { Clock } from './ports/out/clock.ts';
import type { ConnectorCatalog } from './ports/out/connector-catalog.ts';
import type { MirrorCatalog } from './ports/out/mirror-catalog.ts';
import type { Incident, Notifier, SyncIssue } from './ports/out/notifier.ts';
import type { SyncRecordStore } from './ports/out/sync-record-store.ts';
import { labelsFrom } from './views.ts';

type Result = ActivityEntry['result'];
const failed = (outcomes: readonly OutcomeView[]) => outcomes.filter((o) => o.result !== 'ok');
const resultOf = (outcomes: readonly OutcomeView[]): Result => (failed(outcomes).length === 0 ? 'ok' : failed(outcomes).length === outcomes.length ? 'error' : 'warn');
const detailsOf = (outcomes: readonly OutcomeView[]) => failed(outcomes).map((o) => `${o.label}: ${o.detail}`);

// Apunta en el registro de actividad lo que se hace a través de los casos de uso que cambian algo. Envuelve
// el Minigit ya montado: los casos de uso no saben nada del registro. Que no se pueda apuntar nunca impide
// la operación.
const PERMISSION: Readonly<Record<string, string>> = { read: 'lectura', write: 'escritura', admin: 'administración' };

export function withActivity(app: Minigit, log: ActivityLog, clock: Clock, connectors: ConnectorCatalog): Minigit {
  const labelOf = labelsFrom(connectors);
  const note = (kind: ActivityKind, mirror: string | null, summary: string, result: Result = 'ok', details: readonly string[] = []) =>
    log.record({ at: clock.now(), kind, mirror, summary: plainText(summary, 300), result, details: details.map((d) => plainText(d, 500)).slice(0, 20) }).catch(() => undefined);

  return {
    ...app,
    registerMirror: {
      execute: async (input) => {
        const r = await app.registerMirror.execute(input);
        await note('mirror', r.name, `Espejo ${r.name} creado con ${r.targets.map((t) => t.label).join(', ')}`);
        return r;
      },
    },
    createMirror: {
      execute: async (input) => {
        const r = await app.createMirror.execute(input);
        await note('mirror', r.mirror.name, `Espejo ${r.mirror.name} creado y sus repositorios en ${r.repositories.map((x) => x.label).join(', ')}`, 'ok', [...r.notes]);
        return r;
      },
    },
    adoptRepository: {
      execute: async (input) => {
        const r = await app.adoptRepository.execute(input);
        const bad = r.migration.branches.flatMap((b) => b.outcomes);
        await note('mirror', r.mirror.name, `Repositorio de ${labelOf(input.platform)} convertido en el espejo ${r.mirror.name}`, resultOf(bad), [`Origen: ${input.remote}`, ...r.notes, ...detailsOf(bad)]);
        return r;
      },
    },
    editMirror: {
      execute: async (input) => {
        const r = await app.editMirror.execute(input);
        await note('mirror', input.mirror, `Plataformas de ${input.mirror} cambiadas`, r.notes.length ? 'warn' : 'ok', r.notes);
        return r;
      },
    },
    renameMirror: {
      execute: async (input) => {
        const r = await app.renameMirror.execute(input);
        await note('mirror', r.mirror.name, `Espejo ${input.mirror} renombrado a ${r.mirror.name}`, r.notes.length ? 'warn' : 'ok', r.notes);
        return r;
      },
    },
    deleteMirror: {
      execute: async (input) => {
        const r = await app.deleteMirror.execute(input);
        await note('mirror', r.deleted, `Espejo ${r.deleted} borrado`, r.notes.length ? 'warn' : 'ok', r.notes);
        return r;
      },
    },
    deleteEverywhere: {
      keyStatus: () => app.deleteEverywhere.keyStatus(),
      setKey: async (input) => {
        await app.deleteEverywhere.setKey(input);
        await note('mirror', null, 'Clave para borrar cambiada');
      },
      execute: async (input) => {
        const r = await app.deleteEverywhere.execute(input);
        for (const x of r.results) {
          const done = x.outcomes.filter((o) => o.result === 'ok' && o.platform !== 'minigit').map((o) => o.label);
          const summary = x.deleted ? `${x.name} borrado en ${done.join(', ') || 'Minigit'}` : `${x.name} no se pudo borrar del todo`;
          await note('mirror', null, summary, x.deleted ? 'ok' : done.length ? 'warn' : 'error', detailsOf(x.outcomes));
        }
        return r;
      },
    },
    repositorySettings: {
      get: (input) => app.repositorySettings.get(input),
      update: async (input) => {
        const r = await app.repositorySettings.update(input);
        const what = [
          input.name !== undefined ? `nombre ${input.name}` : '',
          input.description !== undefined ? 'descripción' : '',
          input.private !== undefined ? (input.private ? 'privado' : 'público') : '',
          input.archived !== undefined ? (input.archived ? 'archivado' : 'desarchivado') : '',
          input.defaultBranch !== undefined ? `rama por defecto ${input.defaultBranch}` : '',
        ].filter(Boolean);
        await note('mirror', input.mirror, `Ajustes de ${input.mirror} cambiados: ${what.join(', ')}`, resultOf(r.outcomes), detailsOf(r.outcomes));
        return r;
      },
    },
    deleteRef: {
      execute: async (input) => {
        const r = await app.deleteRef.execute(input);
        const what = input.kind === 'branch' ? 'Rama' : 'Etiqueta';
        await note('ref', input.mirror, `${what} ${input.name} borrada${r.deleted ? ' en todas partes' : ' en parte'}`, r.deleted ? resultOf(r.outcomes) : 'warn', [...(r.note ? [r.note] : []), ...detailsOf(r.outcomes)]);
        return r;
      },
    },
    resolveDivergence: {
      execute: async (input) => {
        const r = await app.resolveDivergence.execute(input);
        const kept = input.keep === 'minigit' ? 'Minigit' : labelsOfOutcomes(r.outcomes, input.keep);
        await note('sync', input.mirror, `Divergencia de ${input.branch} resuelta con la versión de ${kept}`, resultOf(r.outcomes), detailsOf(r.outcomes));
        return r;
      },
    },
    migrateMirror: {
      execute: async (input) => {
        const r = await app.migrateMirror.execute(input);
        const outcomes = [...r.branches.flatMap((b) => b.outcomes), ...r.tags];
        await note('sync', input.mirror, `Primera migración de ${input.mirror}: ${r.branches.length} ramas copiadas`, resultOf(outcomes), detailsOf(outcomes));
        return r;
      },
    },
    collaborators: {
      list: (input) => app.collaborators.list(input),
      invite: async (input) => {
        const r = await app.collaborators.invite(input);
        const who = [...new Set(input.people.map((p) => p.login.replace(/^@/, '')))].join(', ');
        await note('people', input.mirror, `${who} invitado con permiso de ${PERMISSION[input.permission] ?? input.permission}`, resultOf(r), detailsOf(r));
        return r;
      },
      remove: async (input) => {
        await app.collaborators.remove(input);
        await note('people', input.mirror, `Acceso de ${input.login} quitado en ${labelOf(input.platform)}`);
      },
      cancelInvitation: async (input) => {
        await app.collaborators.cancelInvitation(input);
        await note('people', input.mirror, `Invitación cancelada en ${labelOf(input.platform)}`);
      },
    },
    issues: {
      issues: (input) => app.issues.issues(input),
      pullRequests: (input) => app.issues.pullRequests(input),
      create: async (input) => {
        const r = await app.issues.create(input);
        await note('issue', input.mirror, `Issue #${r.number} creada en ${labelOf(input.platform)}: ${r.title}`);
        return r;
      },
      setState: async (input) => {
        await app.issues.setState(input);
        await note('issue', input.mirror, `Issue #${input.number} ${input.state === 'closed' ? 'cerrada' : 'reabierta'} en ${labelOf(input.platform)}`);
      },
    },
  };
}

function labelsOfOutcomes(outcomes: readonly OutcomeView[], platform: string): string {
  return outcomes.find((o) => o.platform === platform)?.label ?? platform;
}

// Las incidencias (un aviso de plataforma que no se pudo procesar, una consulta que falla...) también quedan
// en la actividad. Los cambios pendientes y divergencias ya están en el historial de cada rama.
export class ActivityNotifier implements Notifier {
  readonly #log: ActivityLog;
  readonly #clock: Clock;

  constructor(log: ActivityLog, clock: Clock) {
    this.#log = log;
    this.#clock = clock;
  }

  async syncIssue(_issue: SyncIssue): Promise<void> {}

  async incident(incident: Incident): Promise<void> {
    await this.#log.record({
      at: this.#clock.now(),
      kind: 'incident',
      mirror: incident.mirror,
      summary: plainText(incident.title, 300),
      result: 'error',
      details: [plainText(incident.detail, 500)],
    });
  }
}

const SYNC_KIND: Readonly<Record<string, string>> = { push: 'Push replicado', retry: 'Reintento', migration: 'Primera migración', resolution: 'Resolución' };
const KINDS: readonly string[] = ['mirror', 'ref', 'sync', 'people', 'issue', 'incident', 'replication'];

// La actividad completa: el registro y el historial de réplicas de cada rama, juntos y por fecha.
export class ListActivityUseCase implements ListActivity {
  readonly #deps: { readonly log: ActivityLog; readonly catalog: MirrorCatalog; readonly records: SyncRecordStore; readonly connectors: ConnectorCatalog };

  constructor(deps: { log: ActivityLog; catalog: MirrorCatalog; records: SyncRecordStore; connectors: ConnectorCatalog }) {
    this.#deps = deps;
  }

  async execute(input: { mirror?: string | undefined; kind?: string | undefined; before?: string | undefined; limit?: number | undefined }): Promise<ActivityView> {
    const { log, catalog, records, connectors } = this.#deps;
    const labelOf = labelsFrom(connectors);
    const limit = Math.max(1, Math.min(Math.trunc(Number(input.limit ?? 50)) || 50, 200));
    const mirror = input.mirror ? mirrorName(input.mirror) : undefined;
    if (input.kind !== undefined && input.kind !== '' && !KINDS.includes(input.kind)) throw DomainError.validation('Tipo de actividad desconocido.');
    const before = input.before ? new Date(input.before) : undefined;
    if (before && Number.isNaN(before.getTime())) throw DomainError.validation('Fecha no válida.');

    const items: ActivityItemView[] = [];
    if (!input.kind || input.kind !== 'replication') {
      for (const e of await log.list({ mirror, before, limit: limit * 2 })) {
        if (input.kind && e.kind !== input.kind) continue;
        items.push({ at: e.at.toISOString(), kind: e.kind, mirror: e.mirror, branch: null, summary: e.summary, result: e.result, details: [...e.details] });
      }
    }
    if (!input.kind || input.kind === 'replication') {
      const mirrors = mirror ? [mirror] : (await catalog.list()).map((m) => m.name);
      for (const name of mirrors) {
        for (const record of await records.listFor(name)) {
          for (const e of record.history) {
            if (before && e.at >= before) continue;
            const bad = e.outcomes.filter((o) => o.result !== 'ok');
            items.push({
              at: e.at.toISOString(),
              kind: 'replication',
              mirror: name,
              branch: record.branch,
              summary: `${SYNC_KIND[e.kind] ?? e.kind} de ${record.branch} (${e.commit.slice(0, 7)})`,
              result: e.status === 'in_sync' ? 'ok' : e.status === 'diverged' ? 'error' : 'warn',
              details: bad.map((o) => `${labelOf(o.platform)}: ${o.detail}`),
            });
          }
        }
      }
    }
    items.sort((a, b) => b.at.localeCompare(a.at));
    const page = items.slice(0, limit);
    return { items: page, more: items.length > limit, next: items.length > limit ? (page.at(-1)?.at ?? null) : null };
  }
}
