import { DomainError } from '../../domain/errors.ts';
import { plainText } from '../../domain/values.ts';
import type { LocalProjects, LocalProjectsView, LocalProjectView } from '../ports/in/minigit.ts';
import type { Clock } from '../ports/out/clock.ts';
import type { ConnectorCatalog } from '../ports/out/connector-catalog.ts';
import type { LocalRepositories } from '../ports/out/local-repositories.ts';
import type { LocalProject, LocalWorkspace } from '../ports/out/local-workspace.ts';
import type { MirrorCatalog } from '../ports/out/mirror-catalog.ts';

export interface LocalProjectsDeps {
  // Minigit escucha solo en este equipo: si no, nada de esto existe.
  readonly enabled: boolean;
  readonly workspace: LocalWorkspace;
  readonly catalog: MirrorCatalog;
  readonly repositories: LocalRepositories;
  readonly connectors: ConnectorCatalog;
  readonly clock: Clock;
  // Dónde buscar (MINIGIT_LOCAL_ROOTS); null: los discos o la carpeta del usuario.
  readonly roots: readonly string[] | null;
  readonly maxDepth?: number;
}

const normalize = (p: string) => p.trim().replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();

// Los proyectos git de este ordenador: dónde están y a qué apuntan sus remotos (a qué plataforma, o a qué
// espejo de Minigit). La búsqueda en el disco tarda: se hace en segundo plano y se consulta su progreso.
export class LocalProjectsUseCase implements LocalProjects {
  readonly #deps: LocalProjectsDeps;
  #state: { status: 'idle' | 'scanning' | 'done' | 'failed'; scanned: number; found: number; current: string; startedAt: string | null; finishedAt: string | null; error: string | null } = {
    status: 'idle',
    scanned: 0,
    found: 0,
    current: '',
    startedAt: null,
    finishedAt: null,
    error: null,
  };
  #projects: LocalProject[] = [];
  #running: Promise<void> | null = null;

  constructor(deps: LocalProjectsDeps) {
    this.#deps = deps;
  }

  async get(): Promise<LocalProjectsView> {
    this.#check();
    return { ...this.#state, roots: [...this.#roots()], projects: await this.#classify(this.#projects) };
  }

  async scan(): Promise<LocalProjectsView> {
    this.#check();
    if (!this.#running) {
      this.#state = { status: 'scanning', scanned: 0, found: 0, current: '', startedAt: this.#deps.clock.now().toISOString(), finishedAt: null, error: null };
      this.#running = this.#run().finally(() => {
        this.#running = null;
      });
    }
    return this.get();
  }

  // Para pruebas y paradas ordenadas.
  async whenIdle(): Promise<void> {
    await this.#running;
  }

  // Vuelve a leer un proyecto (tras cambiar algo en él).
  async refresh(dir: string): Promise<void> {
    const project = await this.#deps.workspace.inspect(dir);
    this.#projects = this.#projects.map((p) => (p.path === dir && project ? project : p));
  }

  // Si una carpeta es uno de los proyectos encontrados (las acciones solo valen para ellos).
  known(dir: string): boolean {
    return this.#projects.some((p) => p.path === dir);
  }

  async #run(): Promise<void> {
    const { workspace, clock } = this.#deps;
    try {
      const dirs = await workspace.scan(this.#roots(), this.#deps.maxDepth ?? 9, (p) => Object.assign(this.#state, p));
      this.#state.current = 'Revisando los proyectos encontrados…';
      const projects: LocalProject[] = [];
      for (let i = 0; i < dirs.length; i += 8) {
        const batch = await Promise.all(dirs.slice(i, i + 8).map((d) => workspace.inspect(d)));
        projects.push(...batch.filter((p): p is LocalProject => p !== null));
      }
      this.#projects = projects;
      Object.assign(this.#state, { status: 'done', found: projects.length, current: '', finishedAt: clock.now().toISOString() });
    } catch (error) {
      Object.assign(this.#state, { status: 'failed', error: plainText(error instanceof Error ? error.message : String(error), 300), finishedAt: clock.now().toISOString() });
    }
  }

  #roots(): readonly string[] {
    return this.#deps.roots?.length ? this.#deps.roots : this.#deps.workspace.defaultRoots();
  }

  #check(): void {
    if (!this.#deps.enabled) throw DomainError.notFound('Esto solo está disponible con Minigit funcionando en este equipo.');
  }

  // A qué apunta cada remoto: un espejo de Minigit (por su dirección de push, local o por HTTP) o una plataforma.
  async #classify(projects: readonly LocalProject[]): Promise<LocalProjectView[]> {
    const { catalog, repositories, connectors } = this.#deps;
    const mirrors = (await catalog.list()).map((m) => ({ name: m.name as string, push: normalize(repositories.pushUrl(m.name)) }));
    const list = connectors.list();
    const mirrorOf = (url: string): string | null => {
      const n = normalize(url);
      const local = mirrors.find((m) => m.push === n || m.push === normalize(n.replace(/^file:\/\/\/?/, '')));
      if (local) return local.name;
      const http = /^https?:\/\/[^/]+\/git\/([a-z0-9._-]+)\.git$/i.exec(url.trim());
      return http ? (mirrors.find((m) => m.name === http[1]!.toLowerCase())?.name ?? null) : null;
    };
    return projects.map((p) => {
      const remotes = p.remotes.map((r) => {
        const mirror = mirrorOf(r.url);
        return {
          name: plainText(r.name, 100),
          url: plainText(r.url, 2048),
          mirror,
          platforms: mirror ? [] : list.filter((c) => connectors.accepts(c.id, r.url)).map((c) => ({ platform: c.id, label: c.label })),
        };
      });
      return {
        path: p.path,
        name: plainText(p.name, 200),
        branch: p.branch,
        userName: plainText(p.userName, 200),
        userEmail: plainText(p.userEmail, 200),
        remotes,
        mirror: remotes.find((r) => r.mirror)?.mirror ?? null,
      };
    });
  }
}
