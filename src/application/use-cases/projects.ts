import { DomainError } from '../../domain/errors.ts';
import { platformId } from '../../domain/platform.ts';
import { mirrorName, plainText, type MirrorName } from '../../domain/values.ts';
import type {
  ListAccounts,
  ListMirrors,
  ListPlatformRepositories,
  LocalProjects,
  MirrorView,
  OutcomeView,
  PlatformRepositoryView,
  ProjectMirrorView,
  ProjectRepositoryView,
  Projects,
  ProjectState,
  ProjectsView,
  RepositorySettings,
} from '../ports/in/minigit.ts';
import type { Clock } from '../ports/out/clock.ts';
import type { ConnectorCatalog } from '../ports/out/connector-catalog.ts';
import type { HiddenRepositories } from '../ports/out/hidden-repositories.ts';
import type { PlatformApi } from '../ports/out/platform-api.ts';

export interface ProjectsDeps {
  readonly listAccounts: ListAccounts;
  readonly listRepositories: ListPlatformRepositories;
  readonly listMirrors: ListMirrors;
  readonly localProjects: LocalProjects;
  readonly repositorySettings: RepositorySettings;
  readonly connectors: ConnectorCatalog;
  readonly api: PlatformApi;
  readonly clock: Clock;
  readonly hidden: HiddenRepositories;
  // Para que un proyecto archivado en sus plataformas rechace los push también en Minigit.
  readonly repositories: { setArchived(name: MirrorName, archived: boolean): Promise<void> };
  // Minigit funciona en este equipo (hay carpetas del disco que buscar y conectar).
  readonly local: boolean;
}

// Lo que tardan en caducar las listas de repositorios de los servicios: abrir Inicio varias veces seguidas no
// vuelve a preguntar a cada servicio cada vez.
const CACHE_MS = 60_000;
// La misma dirección de repositorio escrita de otra forma (mayúsculas, .git o barra final).
const sameRemote = (remote: string) => remote.trim().toLowerCase().replace(/\/+$/, '').replace(/\.git$/, '');
const message = (error: unknown) => plainText(error instanceof Error ? error.message : String(error), 300);

// Del peor al mejor: el estado de un proyecto es el peor de los de sus servicios.
const SEVERITY: Record<ProjectState, number> = { diverged: 4, pending: 3, outdated: 2, empty: 1, ok: 0 };

// Inicio: todos tus proyectos. Los que lleva Minigit, con cómo están en cada servicio y su carpeta en este
// ordenador; y los de cada cuenta que aún no están en Minigit, separando los tuyos de los compartidos contigo.
export class ProjectsUseCase implements Projects {
  readonly #deps: ProjectsDeps;
  readonly #cache = new Map<string, { at: number; repos: PlatformRepositoryView[] }>();
  #scanStarted = false;

  constructor(deps: ProjectsDeps) {
    this.#deps = deps;
  }

  async list(input: { refresh?: boolean | undefined }): Promise<ProjectsView> {
    const { listAccounts, listMirrors, local } = this.#deps;
    if (input.refresh) this.#cache.clear();
    const [accountViews, mirrorViews, folders, hiddenList] = await Promise.all([listAccounts.execute(), listMirrors.execute(), this.#folders(), this.#deps.hidden.list()]);
    const hidden = new Set(hiddenList);
    const usable = accountViews.filter((a) => a.automate && !a.error);
    const lists = await Promise.all(
      usable.map(async (a) => {
        try {
          return { account: a, repos: await this.#repositories(a.platform), error: null };
        } catch (error) {
          return { account: a, repos: [] as PlatformRepositoryView[], error: message(error) };
        }
      }),
    );

    const accounts = [
      ...lists.map(({ account, error }) => ({ platform: account.platform, label: account.label, login: account.account?.login ?? null, error })),
      // Cuentas configuradas que no se pudieron usar: su pestaña dice por qué.
      ...accountViews.filter((a) => a.configured && a.automate && a.error).map((a) => ({ platform: a.platform, label: a.label, login: null, error: a.error })),
    ];

    // Qué repositorio usa cada proyecto, siempre según los proyectos de ahora (la lista de un servicio se
    // guarda un momento, pero el que se acaba de pasar a Minigit ya sale en Minigit).
    const usedBy = new Map(mirrorViews.flatMap((m) => m.targets.map((t) => [sameRemote(t.remote), m.name] as const)));
    for (const list of lists) list.repos = list.repos.map((r) => ({ ...r, mirror: usedBy.get(sameRemote(r.remote)) ?? null }));
    // Repositorios que aún no están en Minigit, con el mismo nombre en otra cuenta.
    const loose = lists.flatMap(({ account, repos }) => repos.filter((r) => !r.mirror).map((r) => ({ label: account.label, platform: account.platform, name: r.name.toLowerCase() })));
    const repositories: ProjectRepositoryView[] = lists.flatMap(({ account, repos }) =>
      repos.map((r) => ({
        ...r,
        platform: account.platform,
        label: account.label,
        mine: Boolean(account.account) && r.owner.toLowerCase() === account.account!.login.toLowerCase(),
        hidden: hidden.has(r.remote),
        folder: folders.byRemote.get(sameRemote(r.remote)) ?? null,
        alsoIn: r.mirror ? [] : [...new Set(loose.filter((x) => x.platform !== account.platform && x.name === r.name.toLowerCase()).map((x) => x.label))],
      })),
    );

    const byRemote = new Map(repositories.map((r) => [r.remote, r]));
    const mirrors = mirrorViews.map((m) => this.#mirror(m, byRemote, folders.byMirror)).sort((a, b) => a.name.localeCompare(b.name));
    // Lo archivado (o desarchivado) fuera de Minigit, o antes de que existiera esto, se refleja aquí.
    await Promise.all(mirrors.filter((m) => m.archived !== null).map((m) => this.#deps.repositories.setArchived(mirrorName(m.name), m.archived === true).catch(() => undefined)));
    const scanning = local ? (await this.#deps.localProjects.get().catch(() => null))?.status === 'scanning' : false;
    return { accounts, mirrors, repositories, local, scanning };
  }

  async change(input: { mirror?: string | undefined; platform?: string | undefined; remote?: string | undefined; archived?: boolean | undefined; private?: boolean | undefined }): Promise<{ outcomes: readonly OutcomeView[] }> {
    const patch = { ...(input.archived !== undefined ? { archived: input.archived } : {}), ...(input.private !== undefined ? { private: input.private } : {}) };
    if (!Object.keys(patch).length) throw DomainError.validation('Indica qué cambiar (archivado o privado).');
    const done = [input.archived === true ? 'Archivado' : input.archived === false ? 'Desarchivado' : '', input.private === true ? 'Privado' : input.private === false ? 'Público' : ''].filter(Boolean).join(', ');
    this.#cache.clear();
    if (input.mirror) {
      const r = await this.#deps.repositorySettings.update({ mirror: input.mirror, ...patch });
      return { outcomes: r.outcomes };
    }
    if (!input.platform || !input.remote) throw DomainError.validation('Indica el proyecto, o la cuenta y el repositorio.');
    const { connectors, api } = this.#deps;
    const platform = platformId(input.platform);
    const connector = connectors.list().find((c) => c.id === platform);
    if (!connector) throw DomainError.notFound(`No hay una cuenta ${input.platform}.`);
    if (!connectors.accepts(platform, input.remote)) throw DomainError.validation(`Ese repositorio no es de ${connector.label}.`);
    if (!api.canAutomate(platform)) throw DomainError.validation(`Falta el token de ${connector.label}.`);
    try {
      // Lo que ya está como se pide no se toca (archivar lo archivado no es un error).
      const current = await api.repositorySettings(platform, input.remote).catch(() => null);
      const pending = Object.fromEntries(Object.entries(patch).filter(([k, v]) => !current || current[k as 'archived' | 'private'] !== v));
      if (Object.keys(pending).length === 0) return { outcomes: [{ platform, label: connector.label, result: 'ok', detail: `${done}: ya lo estaba` }] };
      await api.updateRepository(platform, input.remote, pending);
      return { outcomes: [{ platform, label: connector.label, result: 'ok', detail: done }] };
    } catch (error) {
      return { outcomes: [{ platform, label: connector.label, result: 'failed', detail: message(error) }] };
    }
  }

  async setHidden(input: { remotes: readonly string[]; hidden: boolean }): Promise<void> {
    if (input.remotes.length === 0 || input.remotes.length > 1000) throw DomainError.validation('Indica qué repositorios ocultar o mostrar.');
    if (input.remotes.some((r) => typeof r !== 'string' || !r.trim() || r.length > 2048)) throw DomainError.validation('Repositorio no válido.');
    await this.#deps.hidden.set(input.remotes, input.hidden);
  }

  async #repositories(platform: string): Promise<PlatformRepositoryView[]> {
    const now = this.#deps.clock.now().getTime();
    const cached = this.#cache.get(platform);
    if (cached && now - cached.at < CACHE_MS) return cached.repos;
    const repos = await this.#deps.listRepositories.execute({ platform });
    this.#cache.set(platform, { at: now, repos });
    return repos;
  }

  // Carpeta de este ordenador de cada proyecto de Minigit. La primera vez se buscan los proyectos del disco en
  // segundo plano: las carpetas aparecen cuando termina.
  async #folders(): Promise<{ byMirror: Map<string, string>; byRemote: Map<string, string> }> {
    const folders = new Map<string, string>();
    const byRemote = new Map<string, string>();
    if (!this.#deps.local) return { byMirror: folders, byRemote };
    const view = await this.#deps.localProjects.get().catch(() => null);
    if (!view) return { byMirror: folders, byRemote };
    if (view.status === 'idle' && !this.#scanStarted) {
      this.#scanStarted = true;
      await this.#deps.localProjects.scan().catch(() => undefined);
    }
    for (const p of view.projects) {
      if (p.mirror && !folders.has(p.mirror)) folders.set(p.mirror, p.path);
      for (const r of p.remotes) if (!byRemote.has(sameRemote(r.url))) byRemote.set(sameRemote(r.url), p.path);
    }
    return { byMirror: folders, byRemote };
  }

  #mirror(m: MirrorView, byRemote: ReadonlyMap<string, ProjectRepositoryView>, folders: ReadonlyMap<string, string>): ProjectMirrorView {
    const outdated = m.branches.some((b) => b.outdated);
    const targets = m.targets.map((t) => {
      let state: ProjectState = m.branches.length === 0 ? 'empty' : outdated ? 'outdated' : 'ok';
      for (const b of m.branches) {
        if (!b.pending?.failed.includes(t.platform)) continue;
        const s: ProjectState = b.status === 'diverged' ? 'diverged' : 'pending';
        if (SEVERITY[s] > SEVERITY[state]) state = s;
      }
      return { platform: t.platform, label: t.label, state };
    });
    const state = targets.reduce<ProjectState>((worst, t) => (SEVERITY[t.state] > SEVERITY[worst] ? t.state : worst), m.branches.length === 0 ? 'empty' : 'ok');
    const known = m.targets.map((t) => byRemote.get(t.remote)).filter((r): r is ProjectRepositoryView => Boolean(r));
    return {
      name: m.name,
      description: known.find((r) => r.description)?.description ?? '',
      state,
      targets,
      folder: folders.get(m.name) ?? null,
      archived: known.length ? known.every((r) => r.archived) : null,
      private: known.length ? known.some((r) => r.private) : null,
      pushUrl: m.pushUrl,
    };
  }
}
