import { DomainError } from '../../domain/errors.ts';
import { platformId } from '../../domain/platform.ts';
import { errorText, mirrorName, plainText } from '../../domain/values.ts';
import type { AdoptBatch, AdoptBatchInput, AdoptBatchItemView, AdoptBatchView, AdoptRepository, MigrateMirror, MigrationView, PushTags, RetryPending } from '../ports/in/minigit.ts';
import type { SyncRecordStore } from '../ports/out/sync-record-store.ts';
import type { Clock } from '../ports/out/clock.ts';
import type { ConnectorCatalog } from '../ports/out/connector-catalog.ts';
import type { MirrorCatalog } from '../ports/out/mirror-catalog.ts';
import type { PlatformApi } from '../ports/out/platform-api.ts';

export interface AdoptBatchDeps {
  // La conversión de un repositorio (la misma que la de uno solo, con su registro en la actividad).
  readonly adopt: AdoptRepository;
  // Para terminar un espejo que se creó pero cuya primera copia no llegó a hacerse.
  readonly migrate: MigrateMirror;
  readonly records: SyncRecordStore;
  readonly catalog: MirrorCatalog;
  readonly connectors: ConnectorCatalog;
  readonly clock: Clock;
  // Para archivar las copias de los que están archivados en su plataforma.
  readonly api: PlatformApi;
  // Para reenviar lo que una plataforma rechazó por estar archivada, una vez desarchivada.
  readonly retry: RetryPending;
  readonly tags: PushTags;
}

const MAX_REPOS = 500;

interface Item {
  remote: string;
  fullName: string;
  name: string;
  private: boolean;
  description: string;
  // Archivado en su plataforma: sus copias también se archivan.
  archived: boolean;
  state: AdoptBatchItemView['state'];
  detail: string;
  // adopt: convertirlo; migrate: ya es espejo pero le falta la primera copia.
  action: 'adopt' | 'migrate';
}

interface Batch {
  platform: string;
  label: string;
  targets: { platform: string; owner?: string | undefined }[];
  targetLabels: string[];
  status: AdoptBatchView['status'];
  startedAt: string;
  finishedAt: string | null;
  items: Item[];
  cancel: boolean;
}

// Convierte muchos repositorios de una cuenta en espejos, en segundo plano y de uno en uno (para no saturar
// las plataformas ni la conexión). Un repositorio que falla no para los demás; los que ya son espejo se saltan;
// un nombre de espejo ya usado se cambia por uno libre. Si Minigit se para a medias, lo hecho queda hecho y
// basta con volver a lanzar la conversión con los que falten.
export class AdoptBatchUseCase implements AdoptBatch {
  readonly #deps: AdoptBatchDeps;
  #batch: Batch | null = null;
  #running: Promise<void> | null = null;

  constructor(deps: AdoptBatchDeps) {
    this.#deps = deps;
  }

  async start(input: AdoptBatchInput): Promise<AdoptBatchView> {
    if (this.#batch?.status === 'running') throw DomainError.conflict('Ya hay una conversión en marcha: espera a que termine o cancélala.');
    const { connectors, catalog } = this.#deps;
    const source = connectors.list().find((c) => c.id === input.platform);
    if (!source) throw DomainError.notFound(`No hay una plataforma ${input.platform}.`);
    if (input.repos.length === 0) throw DomainError.validation('Elige al menos un repositorio.');
    if (input.repos.length > MAX_REPOS) throw DomainError.validation(`Como mucho ${MAX_REPOS} repositorios de una vez.`);
    if (input.targets.length === 0) throw DomainError.validation('Elige al menos otra plataforma.');
    const targetIds = input.targets.map((t) => t.platform);
    if (targetIds.includes(input.platform)) throw DomainError.validation('La plataforma de origen no puede ser también un destino.');
    if (new Set(targetIds).size !== targetIds.length) throw DomainError.validation('Cada plataforma de destino solo puede aparecer una vez.');
    for (const id of targetIds) if (!connectors.list().some((c) => c.id === id)) throw DomainError.notFound(`No hay una plataforma ${id}.`);
    const remotes = new Set<string>();
    for (const r of input.repos) {
      if (!connectors.accepts(input.platform, r.remote)) throw DomainError.validation(`${plainText(r.fullName, 200)} no es un repositorio de ${source.label}.`);
      if (remotes.has(r.remote)) throw DomainError.validation(`${plainText(r.fullName, 200)} está repetido.`);
      remotes.add(r.remote);
    }

    // Nombres: el pedido si está libre; si no, con el propietario delante, y si no, con un número.
    const mirrors = await catalog.list();
    const taken = new Set(mirrors.map((m) => m.name as string));
    const items: Item[] = [];
    for (const r of input.repos) {
      const existing = mirrors.find((m) => m.usesRepository(r.remote));
      const base = {
        remote: r.remote,
        fullName: plainText(r.fullName, 200),
        private: r.private,
        description: plainText(r.description ?? '', 300),
        archived: r.archived === true,
      };
      if (existing) {
        // Un espejo sin ninguna rama sincronizada todavía: se creó pero la copia no llegó a hacerse (o el
        // repositorio estaba vacío). Se vuelve a intentar; uno ya en marcha se salta.
        const fresh = existing.has(platformId(input.platform)) && (await this.#deps.records.listFor(existing.name)).length === 0;
        items.push(
          fresh
            ? { ...base, name: existing.name, state: 'waiting', detail: '', action: 'migrate' }
            : { ...base, name: existing.name, state: 'skipped', detail: `Ya es el espejo ${existing.name}.`, action: 'adopt' },
        );
        continue;
      }
      const name = freeName(r.name, r.fullName, taken);
      taken.add(name);
      items.push({ ...base, name, state: 'waiting', detail: '', action: 'adopt' });
    }

    this.#batch = {
      platform: source.id,
      label: source.label,
      targets: input.targets.map((t) => ({ platform: t.platform, owner: t.owner?.trim() || undefined })),
      targetLabels: input.targets.map((t) => connectors.list().find((c) => c.id === t.platform)!.label),
      status: 'running',
      startedAt: this.#deps.clock.now().toISOString(),
      finishedAt: null,
      items,
      cancel: false,
    };
    const batch = this.#batch;
    this.#running = this.#run(batch).finally(() => {
      this.#running = null;
    });
    return this.#view(batch);
  }

  async current(): Promise<AdoptBatchView | null> {
    return this.#batch ? this.#view(this.#batch) : null;
  }

  async cancel(): Promise<AdoptBatchView> {
    const batch = this.#batch;
    if (!batch || batch.status !== 'running') throw DomainError.conflict('No hay ninguna conversión en marcha.');
    batch.cancel = true;
    return this.#view(batch);
  }

  // Para pruebas y paradas ordenadas.
  async whenIdle(): Promise<void> {
    await this.#running;
  }

  async #run(batch: Batch): Promise<void> {
    for (const item of batch.items) {
      if (item.state !== 'waiting') continue;
      if (batch.cancel) {
        item.state = 'cancelled';
        item.detail = 'Cancelado antes de empezar.';
        continue;
      }
      item.state = 'running';
      try {
        if (item.action === 'migrate') {
          const migration = await this.#deps.migrate.execute({ mirror: item.name, source: batch.platform, allowEmpty: true });
          const s = summary(migration, []);
          Object.assign(item, { ...s, detail: `Espejo que ya existía, completado: ${s.detail}` });
        } else {
          const result = await this.#deps.adopt.execute({
            platform: batch.platform,
            remote: item.remote,
            name: item.name,
            repositoryName: originalName(item.fullName),
            private: item.private,
            description: item.description,
            targets: batch.targets,
          });
          Object.assign(item, summary(result.migration, result.repositories.filter((r) => r.created).map((r) => r.label)));
        }
        await this.#settleArchived(item, batch.platform);
      } catch (error) {
        item.state = 'error';
        item.detail = errorText(error);
      }
    }
    batch.status = batch.cancel ? 'cancelled' : 'done';
    batch.finishedAt = this.#deps.clock.now().toISOString();
  }

  // Una plataforma archivada (por ejemplo, una copia que ya existía archivada) rechaza los push, así que lo que
  // no llegó se quedaría pendiente para siempre. Se desarchiva, se reenvía lo pendiente y las etiquetas, y se
  // vuelve a archivar. Si el original está archivado, sus copias se archivan también. Lo que ya está archivado
  // no se vuelve a archivar (alguna plataforma lo responde con un error). Si algo de esto falla, se avisa sin dar el
  // repositorio por fallido: el espejo ya está hecho.
  async #settleArchived(item: Item, source: string): Promise<void> {
    const { api, catalog, connectors } = this.#deps;
    const mirror = await catalog.get(mirrorName(item.name));
    if (!mirror) return;
    const labelOf = (platform: string) => connectors.list().find((c) => c.id === platform)?.label ?? platform;
    const targets = mirror.targets.map((t) => ({ platform: t.platform as string, remote: t.remote }));
    const archived = new Map<string, boolean>();
    for (const t of targets) {
      const settings = await api.repositorySettings(t.platform, t.remote).catch(() => null);
      if (settings) archived.set(t.platform, settings.archived);
    }
    const problems: string[] = [];
    const reopened: string[] = [];

    // Reenviar a las archivadas lo que rechazaron.
    if (item.state === 'warn' && targets.some((t) => archived.get(t.platform) === true)) {
      for (const t of targets.filter((t) => archived.get(t.platform) === true)) {
        try {
          await api.updateRepository(t.platform, t.remote, { archived: false });
          archived.set(t.platform, false);
          reopened.push(t.platform);
        } catch (error) {
          problems.push(`No se pudo desarchivar en ${labelOf(t.platform)} para copiar (${errorText(error)})`);
        }
      }
      if (reopened.length) {
        const pending = (await this.#deps.records.listFor(mirror.name)).filter((r) => r.pending);
        const results = [];
        for (const r of pending) results.push(await this.#deps.retry.execute({ mirror: mirror.name, branch: r.branch }).catch(() => null));
        const tags = await this.#deps.tags.execute({ mirror: mirror.name }).catch(() => null);
        const branchesOk = results.every((r) => r?.status === 'in_sync');
        const tagsOk = tags !== null && tags.outcomes.every((o) => o.result === 'ok');
        if (branchesOk && tagsOk) {
          const n = (await this.#deps.records.listFor(mirror.name)).length;
          item.state = 'ok';
          item.detail = `${n} ${n === 1 ? 'rama copiada' : 'ramas copiadas'} (${reopened.map(labelOf).join(', ')} estaba archivado: se desarchivó para copiar).`;
        }
        // Las que se desarchivaron vuelven a quedar como estaban (si el original está archivado, se archivan todas abajo).
        if (!item.archived) await this.#archive(targets.filter((t) => reopened.includes(t.platform)), archived, labelOf, problems);
      }
    }

    // El original archivado: se archivan también las copias (y el original, si se desarchivó para copiar).
    if (item.archived) await this.#archive(targets.filter((t) => t.platform !== source || reopened.includes(source)), archived, labelOf, problems);

    if (problems.length) {
      item.state = 'warn';
      item.detail = `${item.detail} ${problems.join('. ')}: hazlo desde Inicio.`.trim();
    } else if (item.archived && targets.some((t) => t.platform !== source)) {
      item.detail = `${item.detail} Archivado también en las copias, como el original.`.trim();
    }
  }

  // Archiva los que no lo estén ya.
  async #archive(targets: readonly { platform: string; remote: string }[], archived: Map<string, boolean>, labelOf: (p: string) => string, problems: string[]): Promise<void> {
    for (const t of targets) {
      if (archived.get(t.platform) === true) continue;
      try {
        await this.#deps.api.updateRepository(t.platform, t.remote, { archived: true });
        archived.set(t.platform, true);
      } catch (error) {
        problems.push(`No se pudo archivar en ${labelOf(t.platform)} (${errorText(error)})`);
      }
    }
  }

  #view(batch: Batch): AdoptBatchView {
    return {
      platform: batch.platform,
      label: batch.label,
      targets: batch.targetLabels,
      status: batch.status,
      total: batch.items.length,
      finished: batch.items.filter((i) => i.state !== 'waiting' && i.state !== 'running').length,
      startedAt: batch.startedAt,
      finishedAt: batch.finishedAt,
      items: batch.items.map(({ remote, fullName, name, state, detail }) => ({ remote, fullName, name, state, detail })),
    };
  }
}

// El nombre del repositorio original (lo último de propietario/nombre), si vale tal cual en otra plataforma.
function originalName(fullName: string): string | undefined {
  const last = fullName.split('/').pop() ?? '';
  return /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(last) && !last.endsWith('.git') ? last : undefined;
}

// Un nombre de espejo válido y libre a partir del nombre del repositorio.
function freeName(requested: string, fullName: string, taken: ReadonlySet<string>): string {
  const clean = (s: string) =>
    s
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, '-')
      .replace(/^[^a-z0-9]+/, '')
      .replace(/-+$/, '')
      .slice(0, 64);
  const valid = (s: string) => {
    try {
      return mirrorName(s) as string;
    } catch {
      return null;
    }
  };
  const base = valid(requested) ?? valid(clean(requested)) ?? valid(clean(fullName.split('/').pop() ?? '')) ?? 'repositorio';
  if (!taken.has(base)) return base;
  const owner = clean(fullName.split('/').slice(0, -1).join('-'));
  const withOwner = owner ? valid(`${owner}-${base}`.slice(0, 64)) : null;
  if (withOwner && !taken.has(withOwner)) return withOwner;
  for (let i = 2; ; i++) {
    const candidate = valid(`${base.slice(0, 60)}-${i}`);
    if (candidate && !taken.has(candidate)) return candidate;
  }
}

// Cómo fue un repositorio: bien, o con avisos si alguna rama o etiqueta no llegó a todas las plataformas.
function summary(migration: MigrationView, created: readonly string[]): { state: 'ok' | 'warn'; detail: string } {
  const branches = migration.branches;
  const badBranches = branches.filter((b) => b.status !== 'in_sync');
  const badTags = migration.tags.filter((t) => t.result !== 'ok');
  const where = created.length ? ` Creado en ${created.join(', ')}.` : '';
  if (branches.length === 0) return { state: 'ok', detail: `Repositorio vacío: el espejo está listo y se llenará con el primer push.${where}` };
  if (badBranches.length || badTags.length) {
    const parts = [
      badBranches.length ? `${badBranches.length} de ${branches.length} ramas sin replicar del todo (${badBranches.map((b) => b.branch).slice(0, 3).join(', ')})` : '',
      badTags.length ? `etiquetas sin copiar en ${badTags.map((t) => t.label).join(', ')}` : '',
    ].filter(Boolean);
    return { state: 'warn', detail: `${parts.join('; ')}: se reintentará solo.${where}` };
  }
  return { state: 'ok', detail: `${branches.length} ${branches.length === 1 ? 'rama copiada' : 'ramas copiadas'}.${where}` };
}
