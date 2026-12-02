import { DomainError } from '../../domain/errors.ts';
import { branchName, errorText, mirrorName, plainText } from '../../domain/values.ts';
import type { BranchesView, FileDiffView, FolderPreviewView, LocalProjects, MergePreviewView, LocalProjectsView, LocalProjectView, ProjectStatusView } from '../ports/in/minigit.ts';
import type { Clock } from '../ports/out/clock.ts';
import type { ConnectorCatalog } from '../ports/out/connector-catalog.ts';
import type { LocalRepositories } from '../ports/out/local-repositories.ts';
import type { LocalProject, LocalWorkspace } from '../ports/out/local-workspace.ts';
import type { MirrorCatalog } from '../ports/out/mirror-catalog.ts';
import type { RemoteAuth, WorkFolderStore } from '../ports/out/work-folder.ts';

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
  // La carpeta de trabajo (donde se descarga y se busca) y el acceso a los servicios para descargar de ellos.
  readonly workFolder: WorkFolderStore;
  readonly auth: RemoteAuth;
  readonly maxDepth?: number;
}

// Nombre de una carpeta nueva: sin separadores ni caracteres que Windows no admite.
const FOLDER = /^[^\\/:*?"<>|\u0000-\u001f]{1,200}$/;
// Nombres que Windows trata de forma especial (dispositivos), o que git confundiría con su propia carpeta.
const RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9]|\.git)(\..*)?$/i;
// Un nombre de carpeta nueva que se crea tal cual: sin separadores, sin . ni .., sin espacio ni punto al final
// (Windows los quita sin avisar) y sin nombres reservados.
const validFolder = (name: string) => FOLDER.test(name) && name !== '.' && name !== '..' && !/[. ]$/.test(name) && !RESERVED.test(name);
const normalize = (p: string) => p.trim().replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
// Una ruta completa de carpeta (Windows o Unix), sin caracteres de control.
const ABSOLUTE = /^(?:[a-zA-Z]:[\\/]|\/)[^\u0000-\u001f]{0,1000}$/;
// Más archivos que esto en un primer commit casi seguro es un error (la carpeta equivocada, o sin .gitignore).
const MAX_FIRST_COMMIT = 20_000;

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

  async get(input: { waitMs?: number } = {}): Promise<LocalProjectsView> {
    this.#check();
    const wait = Math.min(Math.max(Math.floor(input.waitMs ?? 0), 0), 10_000);
    if (wait && this.#running) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([this.#running, new Promise<void>((resolve) => (timer = setTimeout(resolve, wait)))]);
      clearTimeout(timer);
    }
    const state = { ...this.#state };
    const [roots, workFolder] = await Promise.all([this.#roots(), this.#deps.workFolder.get()]);
    return { ...state, roots: [...roots], home: this.#deps.workspace.homeDir(), workFolder, projects: await this.#classify(this.#projects) };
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

  async clone(input: { mirror: string; parent: string; folder: string }): Promise<LocalProjectView> {
    this.#check();
    const mirror = await this.#deps.catalog.get(mirrorName(input.mirror));
    if (!mirror) throw DomainError.notFound(`No existe el espejo ${input.mirror}.`);
    const folder = input.folder.trim() || mirror.name;
    if (!validFolder(folder)) throw DomainError.validation(`Nombre de carpeta no válido: "${input.folder}".`);
    let dest: string;
    try {
      dest = await this.#deps.workspace.clone(this.#deps.repositories.pushUrl(mirror.name), input.parent.trim(), folder);
    } catch (error) {
      throw DomainError.conflict(errorText(error));
    }
    return this.#remember(dest);
  }

  async connect(input: { path: string; mirror: string; mode: string }): Promise<LocalProjectView> {
    this.#check();
    if (!this.known(input.path)) throw DomainError.validation('Ese proyecto no está entre los encontrados en este equipo: búscalo primero.');
    const mirror = await this.#deps.catalog.get(mirrorName(input.mirror));
    if (!mirror) throw DomainError.notFound(`No existe el espejo ${input.mirror}.`);
    if (input.mode !== 'origin' && input.mode !== 'add') throw DomainError.validation('El modo debe ser origin o add.');
    const { workspace, repositories } = this.#deps;
    const project = this.#projects.find((p) => p.path === input.path)!;
    const url = repositories.pushUrl(mirror.name);
    await this.#act(() => (input.mode === 'add' ? workspace.setRemote(input.path, 'minigit', url) : this.#originToMinigit(input.path, project.remotes, url)));
    return this.#remember(input.path);
  }

  // origin pasa a ser Minigit. El de antes no se pierde: queda como "plataforma" (o "plataforma-2"...).
  async #originToMinigit(dir: string, remotes: readonly { name: string; url: string }[], url: string): Promise<void> {
    const { workspace } = this.#deps;
    const origin = remotes.find((r) => r.name === 'origin');
    if (origin && normalize(origin.url) === normalize(url)) return;
    if (origin) {
      let name = 'plataforma';
      for (let i = 2; remotes.some((r) => r.name === name); i++) name = `plataforma-${i}`;
      await workspace.renameRemote(dir, 'origin', name);
    }
    await workspace.setRemote(dir, 'origin', url);
  }

  async pickFolder(input: { title: string }): Promise<{ path: string | null; supported: boolean }> {
    this.#check();
    try {
      return { path: await this.#deps.workspace.pickFolder(plainText(input.title, 100) || 'Elige una carpeta'), supported: true };
    } catch {
      return { path: null, supported: false };
    }
  }

  async openFolder(input: { path: string }): Promise<void> {
    this.#check();
    if (!this.known(input.path)) throw DomainError.validation('Esa carpeta no es de ninguno de tus proyectos.');
    await this.#act(() => this.#deps.workspace.openFolder(input.path));
  }

  async previewFolder(input: { path: string }): Promise<FolderPreviewView> {
    this.#check();
    const dir = input.path.trim();
    const forbidden = this.#forbidden(dir);
    if (forbidden) return { path: dir, exists: false, isRepo: false, insideRepo: null, files: 0, sample: [], warnings: [], branch: null, remotes: [], blocked: forbidden };
    let p;
    try {
      p = await this.#deps.workspace.previewFolder(dir);
    } catch (error) {
      throw DomainError.conflict(errorText(error));
    }
    const blocked = !p.exists
      ? 'Esa carpeta no existe.'
      : p.insideRepo
        ? `Esa carpeta está dentro de otro proyecto git (${p.insideRepo}). Elige la carpeta principal del proyecto.`
        : !p.isRepo && p.files > MAX_FIRST_COMMIT
          ? `Tiene ${p.files.toLocaleString('es-ES')} archivos: demasiados para un proyecto. ¿Es la carpeta correcta? Si lo es, añade un .gitignore con lo que no quieras guardar.`
          : null;
    return {
      path: dir,
      exists: p.exists,
      isRepo: p.isRepo,
      insideRepo: p.insideRepo,
      files: p.files,
      sample: p.sample.map((f) => plainText(f, 300)),
      warnings: p.warnings.map((w) => plainText(w, 500)),
      branch: p.branch,
      remotes: p.remotes.map((r) => ({ name: plainText(r.name, 100), url: plainText(r.url, 2048) })),
      blocked,
    };
  }

  async linkFolder(input: { path: string; mirror: string; message?: string | undefined }): Promise<LocalProjectView> {
    this.#check();
    const mirror = await this.#deps.catalog.get(mirrorName(input.mirror));
    if (!mirror) throw DomainError.notFound(`No existe el proyecto ${input.mirror}.`);
    const preview = await this.previewFolder({ path: input.path });
    if (preview.blocked) throw DomainError.validation(preview.blocked);
    const dir = preview.path;
    const message = (input.message ?? '').trim() || 'Primer commit';
    if (message.length > 5000) throw DomainError.validation('El mensaje es demasiado largo.');
    const { workspace, repositories } = this.#deps;
    await this.#act(async () => {
      if (!preview.isRepo) await workspace.initWithCommit(dir, message);
      const project = await workspace.inspect(dir);
      await this.#originToMinigit(dir, project?.remotes ?? [], repositories.pushUrl(mirror.name));
      await workspace.pushAll(dir, 'origin');
    });
    return this.#remember(dir);
  }

  // Carpetas que nunca son un proyecto: todo un disco, la carpeta del usuario entera o la de Windows.
  #forbidden(dir: string): string | null {
    if (!ABSOLUTE.test(dir)) return 'Indica la ruta completa de la carpeta.';
    const n = normalize(dir);
    if (/^[a-z]:$/.test(n) || n === '') return 'No se puede usar un disco entero: elige la carpeta del proyecto.';
    if (n === normalize(this.#deps.workspace.homeDir())) return 'No se puede usar toda tu carpeta de usuario: elige la carpeta del proyecto.';
    if (/^[a-z]:\/(windows|program files( \(x86\))?|programdata)(\/|$)/.test(n)) return 'Esa carpeta es del sistema: elige la carpeta de tu proyecto.';
    return null;
  }

  async status(input: { path: string }): Promise<ProjectStatusView> {
    this.#project(input.path);
    return this.#status(input.path, true);
  }

  async discard(input: { path: string; file?: string | undefined }): Promise<ProjectStatusView> {
    this.#project(input.path);
    await this.#act(() => (input.file ? this.#deps.workspace.discardFile(input.path, input.file) : this.#deps.workspace.discardAll(input.path)));
    return this.#status(input.path, false);
  }

  async branches(input: { path: string }): Promise<BranchesView> {
    this.#project(input.path);
    const b = await this.#do(() => this.#deps.workspace.branches(input.path));
    return {
      current: b.current === null ? null : plainText(b.current, 255),
      main: plainText(b.main, 255),
      branches: b.branches.map((x) => ({ name: plainText(x.name, 255), current: x.current, upstream: x.upstream === null ? null : plainText(x.upstream, 300), remoteOnly: x.remoteOnly, unique: x.unique })),
    };
  }

  async switchBranch(input: { path: string; branch: string; carry: boolean }): Promise<ProjectStatusView> {
    this.#project(input.path);
    const branch = branchName(input.branch);
    await this.#act(() => this.#deps.workspace.switchBranch(input.path, branch, input.carry));
    await this.refresh(input.path);
    return this.#status(input.path, false);
  }

  async createBranch(input: { path: string; name: string; from?: string | undefined }): Promise<ProjectStatusView> {
    this.#project(input.path);
    const name = branchName(input.name.trim());
    const from = input.from?.trim() ? branchName(input.from.trim()) : null;
    await this.#act(() => this.#deps.workspace.createBranch(input.path, name, from));
    await this.refresh(input.path);
    return this.#status(input.path, false);
  }

  async mergePreview(input: { path: string; branch: string }): Promise<MergePreviewView> {
    this.#project(input.path);
    const branch = branchName(input.branch);
    const { main } = await this.#do(() => this.#deps.workspace.branches(input.path));
    if (branch === main) throw DomainError.validation(`${branch} ya es la rama principal.`);
    const p = await this.#do(() => this.#deps.workspace.mergePreview(input.path, branch, main));
    return { branch, into: plainText(main, 255), commits: p.commits.map((c) => plainText(c, 300)), offline: p.offline };
  }

  async merge(input: { path: string; branch: string; keepConflicts: boolean }): Promise<{ conflicts: readonly string[]; status: ProjectStatusView }> {
    this.#project(input.path);
    const branch = branchName(input.branch);
    const { main } = await this.#do(() => this.#deps.workspace.branches(input.path));
    if (branch === main) throw DomainError.validation(`${branch} ya es la rama principal.`);
    const r = await this.#do(() => this.#deps.workspace.merge(input.path, branch, main, input.keepConflicts));
    await this.refresh(input.path);
    return { conflicts: r.conflicts.map((f) => plainText(f, 4096)), status: await this.#status(input.path, false) };
  }

  async abortMerge(input: { path: string }): Promise<ProjectStatusView> {
    this.#project(input.path);
    await this.#act(() => this.#deps.workspace.abortMerge(input.path));
    return this.#status(input.path, false);
  }

  async deleteBranch(input: { path: string; name: string; force: boolean }): Promise<BranchesView> {
    this.#project(input.path);
    const name = branchName(input.name);
    await this.#act(() => this.#deps.workspace.deleteBranch(input.path, name, input.force));
    return this.branches(input);
  }

  // Una operación del disco que devuelve algo: su error, como conflicto con el motivo.
  async #do<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      throw DomainError.conflict(errorText(error, 500));
    }
  }

  async diff(input: { path: string; file: string }): Promise<FileDiffView> {
    this.#project(input.path);
    if (!input.file || input.file.length > 4096) throw DomainError.validation('Indica el archivo.');
    let d;
    try {
      d = await this.#deps.workspace.diffFile(input.path, input.file);
    } catch (error) {
      throw DomainError.conflict(errorText(error, 500));
    }
    return { file: plainText(input.file, 4096), text: plainText(d.text, 400_000), binary: d.binary, truncated: d.truncated };
  }

  async ignore(input: { path: string; files: readonly string[] }): Promise<ProjectStatusView> {
    this.#project(input.path);
    if (input.files.length === 0 || input.files.length > 500) throw DomainError.validation('Indica qué archivos ignorar.');
    await this.#act(() => this.#deps.workspace.ignoreLocally(input.path, input.files));
    return this.#status(input.path, false);
  }

  async pull(input: { path: string }): Promise<ProjectStatusView> {
    this.#project(input.path);
    await this.#act(() => this.#deps.workspace.pull(input.path));
    return this.#status(input.path, false);
  }

  async publish(input: { path: string; message: string }): Promise<ProjectStatusView> {
    this.#project(input.path);
    const message = input.message.trim();
    const current = await this.#deps.workspace.status(input.path, false);
    if (current.changes.length && !message) throw DomainError.validation('Escribe qué has cambiado (el mensaje del commit).');
    if (message.length > 5000) throw DomainError.validation('El mensaje es demasiado largo.');
    await this.#act(() => this.#deps.workspace.commitAndPush(input.path, message));
    await this.refresh(input.path);
    return this.#status(input.path, false);
  }

  #project(dir: string): void {
    this.#check();
    if (!this.known(dir)) throw DomainError.validation('Ese proyecto no está entre los encontrados en este equipo: búscalo primero.');
  }

  async #act(work: () => Promise<void>): Promise<void> {
    try {
      await work();
    } catch (error) {
      throw DomainError.conflict(errorText(error, 500));
    }
  }

  async #status(dir: string, fetch: boolean): Promise<ProjectStatusView> {
    let s;
    try {
      s = await this.#deps.workspace.status(dir, fetch);
    } catch (error) {
      throw DomainError.conflict(errorText(error, 500));
    }
    return {
      path: dir,
      branch: s.branch,
      upstream: s.upstream,
      ahead: s.ahead,
      behind: s.behind,
      changes: s.changes.map((c) => ({ code: c.code, file: plainText(c.file, 4096), from: c.from === null ? null : plainText(c.from, 4096) })),
      incoming: s.incoming.map((x) => plainText(x, 300)),
      outgoing: s.outgoing.map((x) => plainText(x, 300)),
      merging: s.merging,
      conflicts: s.conflicts.map((f) => plainText(f, 4096)),
      recent: s.recent.map((c) => ({ sha: c.sha, subject: plainText(c.subject, 300), author: plainText(c.author, 200), date: c.date, pushed: c.pushed })),
      offline: s.offline,
    };
  }

  async #remember(dir: string): Promise<LocalProjectView> {
    const project = await this.#deps.workspace.inspect(dir);
    if (!project) throw DomainError.conflict(`No se pudo leer ${dir}.`);
    this.#projects = [...this.#projects.filter((p) => p.path !== dir), project].sort((a, b) => a.path.localeCompare(b.path));
    return (await this.#classify([project]))[0]!;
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
      const dirs = await workspace.scan(await this.#roots(), this.#deps.maxDepth ?? 9, (p) => Object.assign(this.#state, p));
      this.#state.current = 'Revisando los proyectos encontrados…';
      const projects: LocalProject[] = [];
      for (let i = 0; i < dirs.length; i += 8) {
        const batch = await Promise.all(dirs.slice(i, i + 8).map((d) => workspace.inspect(d)));
        projects.push(...batch.filter((p): p is LocalProject => p !== null));
      }
      this.#projects = projects;
      Object.assign(this.#state, { status: 'done', found: projects.length, current: '', finishedAt: clock.now().toISOString() });
    } catch (error) {
      Object.assign(this.#state, { status: 'failed', error: errorText(error), finishedAt: clock.now().toISOString() });
    }
  }

  // Dónde buscar: las carpetas configuradas (MINIGIT_LOCAL_ROOTS), si no la carpeta de trabajo, y si no los discos.
  async #roots(): Promise<readonly string[]> {
    if (this.#deps.roots?.length) return this.#deps.roots;
    const work = await this.#deps.workFolder.get().catch(() => null);
    return work ? [work] : this.#deps.workspace.defaultRoots();
  }

  async workFolder(): Promise<{ path: string | null; home: string }> {
    this.#check();
    return { path: await this.#deps.workFolder.get(), home: this.#deps.workspace.homeDir() };
  }

  // Cambia la carpeta de trabajo y vuelve a buscar los proyectos (ahora se busca en ella).
  async setWorkFolder(input: { path: string }): Promise<{ path: string | null; home: string }> {
    this.#check();
    const dir = input.path.trim();
    if (!ABSOLUTE.test(dir)) throw DomainError.validation('Indica la ruta completa de la carpeta.');
    const n = normalize(dir);
    if (/^[a-z]:$/.test(n) || n === '') throw DomainError.validation('No se puede usar un disco entero: elige una carpeta.');
    if (/^[a-z]:\/(windows|program files( \(x86\))?|programdata)(\/|$)/.test(n)) throw DomainError.validation('Esa carpeta es del sistema: elige otra.');
    const preview = await this.#deps.workspace.previewFolder(dir).catch(() => null);
    if (!preview?.exists) throw DomainError.validation(`No existe la carpeta ${dir}.`);
    await this.#deps.workFolder.set(dir);
    if (!this.#deps.roots?.length) await this.scan();
    return this.workFolder();
  }

  // Descarga en la carpeta de trabajo un proyecto de Minigit (su origin es Minigit) o un repositorio de una cuenta,
  // directamente del servicio (con su token si es privado; el token no se queda en la carpeta).
  async download(input: { mirror?: string | undefined; platform?: string | undefined; remote?: string | undefined; name?: string | undefined }): Promise<LocalProjectView> {
    this.#check();
    const parent = await this.#deps.workFolder.get();
    if (!parent) throw DomainError.validation('Elige antes tu carpeta de trabajo (en Ajustes).');
    if (input.mirror) return this.clone({ mirror: input.mirror, parent, folder: input.name ?? '' });
    const { platform, remote } = input;
    if (!platform || !remote) throw DomainError.validation('Indica el proyecto, o la cuenta y el repositorio.');
    if (!this.#deps.connectors.list().some((c) => c.id === platform)) throw DomainError.notFound(`No hay una cuenta ${platform}.`);
    if (!this.#deps.connectors.accepts(platform, remote)) throw DomainError.validation('Ese repositorio no es de esa cuenta.');
    const folder = (input.name ?? '').trim() || (remote.split(/[\\/]/).filter(Boolean).pop() ?? '').replace(/\.git$/i, '');
    if (!validFolder(folder)) throw DomainError.validation(`Nombre de carpeta no válido: "${folder}".`);
    let dest: string;
    try {
      dest = await this.#deps.workspace.clone(remote, parent, folder, this.#deps.auth.authHeader(platform, remote));
    } catch (error) {
      throw DomainError.conflict(errorText(error));
    }
    return this.#remember(dest);
  }

  #check(): void {
    if (!this.#deps.enabled) throw DomainError.notFound('Esto solo está disponible con Minigit funcionando en este equipo.');
  }

  // A qué apunta cada remoto: un espejo de Minigit (por su dirección de push, local o por HTTP) o una plataforma.
  async #classify(projects: readonly LocalProject[]): Promise<LocalProjectView[]> {
    const { catalog, repositories, connectors } = this.#deps;
    const all = await catalog.list();
    const mirrors = all.map((m) => ({ name: m.name as string, push: normalize(repositories.pushUrl(m.name)) }));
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
        remotes,
        mirror: remotes.find((r) => r.mirror)?.mirror ?? null,
        suggestedMirror: remotes.some((r) => r.mirror) ? null : (all.find((m) => p.remotes.some((r) => m.usesRepository(r.url)))?.name ?? null),
      };
    });
  }
}
