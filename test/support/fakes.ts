import type { LocalProject, LocalWorkspace, ProjectStatus, ScanProgress } from '../../src/application/ports/out/local-workspace.ts';
import type { ActivityEntry, ActivityLog } from '../../src/application/ports/out/activity-log.ts';
import { ListActivityUseCase, withActivity } from '../../src/application/activity.ts';
import type { RepositoryBrowser } from '../../src/application/ports/out/repository-browser.ts';
import { KeyedLock } from '../../src/application/keyed-lock.ts';
import type { Minigit } from '../../src/application/ports/in/minigit.ts';
import type { Clock } from '../../src/application/ports/out/clock.ts';
import type { ConnectorCatalog, ConnectorInfo, WebhookEvent, WebhookRequest } from '../../src/application/ports/out/connector-catalog.ts';
import type { LocalBranch, LocalRepositories } from '../../src/application/ports/out/local-repositories.ts';
import type { MirrorCatalog } from '../../src/application/ports/out/mirror-catalog.ts';
import type { Incident, Notifier, SyncIssue } from '../../src/application/ports/out/notifier.ts';
import type { FetchedBranch, PushRequest, RemoteGit, RemoteTarget } from '../../src/application/ports/out/remote-git.ts';
import type { WebhookSecrets } from '../../src/application/ports/out/webhook-secrets.ts';
import type { CreatedRepository, PlatformApi, RepositoryRequest, WebhookRequest as WebhookSetup , RemoteRepository , RepositoryPatch, RepositorySettings , Permission , IssueSummary, PullRequestSummary } from '../../src/application/ports/out/platform-api.ts';
import { ConfigureWebhooksUseCase } from '../../src/application/use-cases/configure-webhooks.ts';
import { CreateMirrorUseCase } from '../../src/application/use-cases/create-mirror.ts';
import { DeleteMirrorUseCase, EditMirrorUseCase, RenameMirrorUseCase } from '../../src/application/use-cases/manage-mirror.ts';
import { TestNotificationsUseCase } from '../../src/application/use-cases/test-notifications.ts';
import type { SyncRecordStore } from '../../src/application/ports/out/sync-record-store.ts';
import { GetMirrorUseCase } from '../../src/application/use-cases/get-mirror.ts';
import { GetWebhooksUseCase } from '../../src/application/use-cases/get-webhooks.ts';
import { ReceiveWebhookUseCase } from '../../src/application/use-cases/receive-webhook.ts';
import { PreviewResolutionUseCase, ResolveDivergenceUseCase } from '../../src/application/use-cases/resolve-divergence.ts';
import { DeleteRefUseCase, PreviewRefDeletionUseCase } from '../../src/application/use-cases/delete-ref.ts';
import { AdoptRepositoryUseCase, ListAccountsUseCase, ListPlatformRepositoriesUseCase } from '../../src/application/use-cases/accounts.ts';
import { RepositorySettingsUseCase } from '../../src/application/use-cases/repository-settings.ts';
import { CollaboratorsUseCase } from '../../src/application/use-cases/collaborators.ts';
import { IssuesUseCase } from '../../src/application/use-cases/issues.ts';
import { LocalProjectsUseCase } from '../../src/application/use-cases/local-projects.ts';
import { LocalIdentityUseCase } from '../../src/application/use-cases/local-identity.ts';
import { AccountSetupUseCase } from '../../src/application/use-cases/account-setup.ts';
import { AdoptBatchUseCase } from '../../src/application/use-cases/adopt-batch.ts';
import { ProjectsUseCase } from '../../src/application/use-cases/projects.ts';
import type { ConnectorSetup } from '../../src/application/ports/out/connector-setup.ts';
import type { HiddenRepositories } from '../../src/application/ports/out/hidden-repositories.ts';
import type { GitIdentity, LocalIdentityStore, SshKey } from '../../src/application/ports/out/local-identity.ts';
import { GetOverviewUseCase } from '../../src/application/use-cases/get-overview.ts';
import { ExploreRepositoryUseCase } from '../../src/application/use-cases/explore-repository.ts';
import { ReconcileUseCase } from '../../src/application/use-cases/reconcile.ts';
import { PlatformPuller } from '../../src/application/platform-puller.ts';
import { ListConnectorsUseCase } from '../../src/application/use-cases/list-connectors.ts';
import { ListMirrorsUseCase } from '../../src/application/use-cases/list-mirrors.ts';
import { MigrateMirrorUseCase } from '../../src/application/use-cases/migrate-mirror.ts';
import { PushChangeUseCase } from '../../src/application/use-cases/push-change.ts';
import { PushTagsUseCase } from '../../src/application/use-cases/push-tags.ts';
import { RegisterMirrorUseCase } from '../../src/application/use-cases/register-mirror.ts';
import { RecoverInterruptedUseCase } from '../../src/application/use-cases/recover-interrupted.ts';
import { RetryPendingUseCase } from '../../src/application/use-cases/retry-pending.ts';
import { SyncMirrorUseCase } from '../../src/application/use-cases/sync-mirror.ts';
import type { Mirror } from '../../src/domain/mirror.ts';
import type { PushOutcome, PushResult, SyncRecord } from '../../src/domain/sync-record.ts';
import { branchName, commitSha } from '../../src/domain/values.ts';

export const SHA_A = 'a'.repeat(40);
export const SHA_B = 'b'.repeat(40);
export const SHA_C = 'c'.repeat(40);

export class MemoryCatalog implements MirrorCatalog {
  readonly mirrors = new Map<string, Mirror>();
  async get(name: string) {
    return this.mirrors.get(name) ?? null;
  }
  async list() {
    return [...this.mirrors.values()];
  }
  async save(mirror: Mirror) {
    this.mirrors.set(mirror.name, mirror);
  }
  async remove(name: string) {
    this.mirrors.delete(name);
  }
}

export class MemoryRecords implements SyncRecordStore {
  readonly records = new Map<string, SyncRecord>();
  async get(mirror: string, branch: string) {
    return this.records.get(`${mirror}/${branch}`) ?? null;
  }
  async listFor(mirror: string) {
    return [...this.records.values()].filter((r) => r.mirror === mirror);
  }
  async save(record: SyncRecord) {
    this.records.set(`${record.mirror}/${record.branch}`, record);
  }
  async remove(mirror: string, branch: string) {
    this.records.delete(`${mirror}/${branch}`);
  }
  async removeFor(mirror: string) {
    for (const key of [...this.records.keys()]) if (key.startsWith(`${mirror}/`)) this.records.delete(key);
  }
}

export class MemoryRepositories implements LocalRepositories {
  readonly provisioned: string[] = [];
  // Ramas del repositorio local, y las que tiene la plataforma de origen (llegan con un fetch).
  branches: LocalBranch[] = [];
  remoteBranches: LocalBranch[] = [];
  async provision(name: string) {
    this.provisioned.push(name);
  }
  pushUrl(name: string) {
    return `/repos/${name}.git`;
  }
  async listBranches() {
    return this.branches;
  }
  // Commits que no están en el repositorio local (por defecto, están todos).
  readonly missing = new Set<string>();
  async hasCommit(_name: string, commit: string) {
    return !this.missing.has(commit);
  }
  // Punta de cada rama del repositorio local.
  readonly heads = new Map<string, string>();
  async branchHead(_name: string, branch: string) {
    return (this.heads.get(branch) ?? null) as never;
  }
  // Historia de commits: hijo -> padre.
  readonly parents = new Map<string, string>();
  async isAncestor(_name: string, ancestor: string, descendant: string) {
    for (let c: string | undefined = descendant; c !== undefined; c = this.parents.get(c)) if (c === ancestor) return true;
    return false;
  }
  async advanceBranch(_name: string, branch: string, to: string, from: string | null) {
    if ((this.heads.get(branch) ?? null) !== from) return false;
    this.heads.set(branch, to);
    return true;
  }
  // Historial de marcas de ocupado: [espejo, motivo o null].
  readonly busy: [string, string | null][] = [];
  async setBusy(name: string, reason: string | null) {
    this.busy.push([name, reason]);
  }
  async isBusy(name: string) {
    return [...this.busy].reverse().find(([n]) => n === name)?.[1] != null;
  }
  readonly renames: string[] = [];
  async rename(from: string, to: string) {
    this.renames.push(`${from}->${to}`);
  }
  readonly removed: string[] = [];
  async remove(name: string) {
    this.removed.push(name);
  }
  readonly resets: string[] = [];
  async reset(name: string) {
    this.resets.push(name);
    this.branches = [];
  }
  // Lo que hay en la historia de `commit` y no en la de `exclude` (según `parents`).
  async commitsOnlyIn(_name: string, commit: string, exclude: string, limit: number) {
    const excluded = new Set<string>();
    for (let c: string | undefined = exclude; c !== undefined; c = this.parents.get(c)) excluded.add(c);
    const only: string[] = [];
    for (let c: string | undefined = commit; c !== undefined && !excluded.has(c); c = this.parents.get(c)) only.push(c);
    const commits = only.slice(0, limit).map((sha) => ({ sha: commitSha(sha), subject: `commit ${sha.slice(0, 7)}`, author: 'x', date: '2026-01-01T00:00:00Z' }));
    return { total: only.length, commits };
  }
  defaultName = 'main';
  async defaultBranch() {
    return branchName(this.defaultName);
  }
  async setDefaultBranch(_name: string, branch: string) {
    this.defaultName = branch;
  }
  // Etiquetas del repositorio local: nombre -> objeto.
  readonly tags = new Map<string, string>();
  async tagTarget(_name: string, tag: string) {
    return this.tags.get(tag) ?? null;
  }
  readonly deletedRefs: string[] = [];
  async deleteRef(_name: string, ref: string, expected: string) {
    const [kind, ...rest] = ref.slice('refs/'.length).split('/');
    const key = rest.join('/');
    const map = kind === 'heads' ? this.heads : this.tags;
    if (map.get(key) !== expected) return false;
    map.delete(key);
    this.deletedRefs.push(ref);
    return true;
  }
  // Ramas que tiene el origen de una migración.
  setRemoteBranches(list: Record<string, string>) {
    this.remoteBranches = Object.entries(list).map(([b, sha]) => ({ branch: branchName(b), commit: commitSha(sha) }));
  }
}

// Conectores de prueba con nombres neutros: el núcleo no debe depender de ninguna plataforma concreta.
export class MemoryConnectors implements ConnectorCatalog {
  readonly connectors: ConnectorInfo[] = ['uno', 'dos', 'tres'].map((id) => ({
    id,
    label: id.toUpperCase(),
    configured: true,
    urlExample: `https://${id}.example/r.git`,
  }));
  list() {
    return this.connectors;
  }
  // Cada conector solo acepta remotos https de su propio dominio.
  accepts(platform: string, remote: string) {
    return remote.startsWith(`https://${platform}.example/`);
  }
  // Formato de prueba: el secreto va tal cual en x-firma; el cuerpo es el evento en JSON.
  parseWebhook(_platform: string, { headers, body, secret }: WebhookRequest): WebhookEvent {
    if (headers['x-firma'] !== secret) return { kind: 'unauthorized' };
    return JSON.parse(body) as WebhookEvent;
  }
}

// API de plataformas en memoria: crea repositorios https://<plataforma>.example/<dueño>/<nombre>.git.
export class FakePlatformApi implements PlatformApi {
  readonly calls: string[] = [];
  readonly existing = new Set<string>();
  readonly failing = new Set<string>();
  readonly withoutToken = new Set<string>();
  canAutomate(platform: string) {
    return !this.withoutToken.has(platform);
  }
  async account(platform: string) {
    if (this.failing.has(platform)) throw new Error('token caducado');
    return { login: `yo-${platform}`, name: `Yo en ${platform}` };
  }
  // Ajustes de cada repositorio, por dirección.
  readonly settings = new Map<string, RepositorySettings>();
  async repositorySettings(platform: string, remote: string) {
    if (this.failing.has(platform)) throw new Error('sin permiso');
    return this.settings.get(remote) ?? { name: remote.split('/').pop()!.replace(/\.git$/, ''), fullName: remote, private: true, description: '', archived: false, defaultBranch: 'main', webUrl: '', remote };
  }
  async updateRepository(platform: string, remote: string, patch: RepositoryPatch) {
    this.calls.push(`update:${platform}:${JSON.stringify(patch)}`);
    if (this.failing.has(platform)) throw new Error('sin permiso');
    const current = await this.repositorySettings(platform, remote);
    const renamed = patch.name ? remote.replace(/[^/]+\.git$/, `${patch.name}.git`) : remote;
    const next = { ...current, ...patch, defaultBranch: patch.defaultBranch ?? current.defaultBranch, name: patch.name ?? current.name, remote: renamed };
    this.settings.delete(remote);
    this.settings.set(renamed, next);
    return next;
  }
  // Personas con acceso en cada plataforma: plataforma -> login -> permiso; invitaciones pendientes.
  readonly people: Record<string, Map<string, Permission>> = {};
  readonly invites: Record<string, { id: string; login: string; permission: Permission }[]> = {};
  async collaborators(platform: string) {
    if (this.failing.has(platform)) throw new Error('sin permiso');
    return {
      members: [...(this.people[platform] ?? new Map())].map(([login, permission]) => ({ login, name: login, permission })),
      invitations: this.invites[platform] ?? [],
    };
  }
  async addCollaborator(platform: string, _remote: string, login: string, permission: Permission) {
    this.calls.push(`add:${platform}:${login}:${permission}`);
    if (this.failing.has(platform)) throw new Error('sin permiso');
    if (platform === 'uno') {
      (this.invites[platform] ??= []).push({ id: String((this.invites[platform]?.length ?? 0) + 1), login, permission });
      return 'invited' as const;
    }
    (this.people[platform] ??= new Map()).set(login, permission);
    return 'added' as const;
  }
  async removeCollaborator(platform: string, _remote: string, login: string) {
    this.calls.push(`remove:${platform}:${login}`);
    if (!this.people[platform]?.delete(login)) throw new Error(`${login} no tiene acceso`);
  }
  async addSshKey(platform: string, title: string, key: string) {
    this.calls.push(`ssh-key:${platform}:${title}:${key}`);
    if (this.failing.has(platform)) throw new Error('el token no puede añadir claves');
  }
  async cancelInvitation(platform: string, _remote: string, id: string) {
    this.calls.push(`cancel:${platform}:${id}`);
    this.invites[platform] = (this.invites[platform] ?? []).filter((i) => i.id !== id);
  }
  // Issues y pull requests de cada plataforma.
  readonly issueStore: Record<string, IssueSummary[]> = {};
  readonly pulls: Record<string, PullRequestSummary[]> = {};
  async issues(platform: string, _remote: string, state: 'open' | 'closed') {
    if (this.failing.has(platform)) throw new Error('sin permiso');
    return (this.issueStore[platform] ?? []).filter((i) => i.state === state);
  }
  async createIssue(platform: string, _remote: string, issue: { title: string; body: string }) {
    this.calls.push(`issue:${platform}:${issue.title}`);
    const list = (this.issueStore[platform] ??= []);
    const created = { number: list.length + 1, title: issue.title, author: 'yo', state: 'open' as const, comments: 0, labels: [], createdAt: 'd', updatedAt: 'd', webUrl: '' };
    list.push(created);
    return created;
  }
  async setIssueState(platform: string, _remote: string, number: number, state: 'open' | 'closed') {
    const list = this.issueStore[platform] ?? [];
    const i = list.findIndex((x) => x.number === number);
    if (i < 0) throw new Error('no existe');
    list[i] = { ...list[i]!, state };
  }
  async pullRequests(platform: string, _remote: string, state: 'open' | 'closed') {
    if (this.failing.has(platform)) throw new Error('sin permiso');
    return (this.pulls[platform] ?? []).filter((p) => (state === 'open' ? p.state === 'open' : p.state !== 'open'));
  }
  // Repositorios de cada plataforma: los que se crearon y los programados.
  readonly repositories: Record<string, RemoteRepository[]> = {};
  async listRepositories(platform: string, limit: number) {
    this.calls.push(`list:${platform}:${limit}`);
    if (this.failing.has(platform)) throw new Error('sin permiso');
    return this.repositories[platform] ?? [];
  }
  async createRepository(platform: string, r: RepositoryRequest): Promise<CreatedRepository> {
    this.calls.push(`repo:${platform}:${r.owner ?? 'yo'}/${r.name}:${r.private ? 'privado' : 'público'}`);
    if (this.failing.has(platform)) throw new Error('sin permiso');
    const remote = `https://${platform}.example/${r.owner ?? 'yo'}/${r.name}.git`;
    const created = !this.existing.has(remote);
    this.existing.add(remote);
    return { remote, created };
  }
  async removeWebhook(platform: string, w: { remote: string; url: string }) {
    this.calls.push(`unhook:${platform}:${w.url}`);
    if (this.failing.has(platform)) throw new Error('sin permiso');
    return 'removed' as const;
  }
  async ensureWebhook(platform: string, w: WebhookSetup) {
    this.calls.push(`hook:${platform}:${w.url}:${w.secret}`);
    if (this.failing.has(platform)) throw new Error('sin permiso');
    return 'created' as const;
  }
}

export class MemoryWebhookSecrets implements WebhookSecrets {
  async secretFor(mirror: string, platform: string) {
    return `secreto-${mirror}-${platform}`;
  }
  readonly forgotten: string[] = [];
  async forget(mirror: string) {
    this.forgotten.push(mirror);
  }
  readonly renamed: string[] = [];
  async rename(from: string, to: string) {
    this.renamed.push(`${from}->${to}`);
  }
}

type Scripted = PushResult | 'throw';

// Responde con el resultado programado para cada plataforma (por defecto, ok).
export class ScriptedGit implements RemoteGit {
  readonly calls: { op: 'push' | 'tags' | 'fetch'; platform: string; branch?: string; commit?: string; remote: string; lease?: string | null }[] = [];
  readonly next: Record<string, Scripted> = {};
  readonly nextFetch: Record<string, Scripted> = {};
  // Lo que hace un fetch correcto en el repositorio local.
  onFetch: () => void = () => undefined;

  async push(r: PushRequest): Promise<PushOutcome> {
    this.calls.push({ op: 'push', platform: r.platform, branch: r.branch, commit: r.commit, remote: r.remote, ...(r.lease !== undefined ? { lease: r.lease } : {}) });
    // Con lease, la plataforma solo acepta si sigue donde se esperaba.
    const current = this.platformHeads.get(`${r.platform}/${r.branch}`) ?? null;
    if (r.lease !== undefined && this.platformHeads.size > 0 && current !== r.lease) {
      return { platform: r.platform, result: 'rejected', detail: 'stale info' };
    }
    const outcome = this.#answer(r, this.next[r.platform]);
    // Un envío correcto mueve la rama en la plataforma, como haría git.
    if (outcome.result === 'ok') this.platformHeads.set(`${r.platform}/${r.branch}`, r.commit);
    return outcome;
  }
  async pushTags(t: RemoteTarget): Promise<PushOutcome> {
    this.calls.push({ op: 'tags', platform: t.platform, remote: t.remote });
    return this.#answer(t, this.next[t.platform]);
  }
  // Punta de cada rama en cada plataforma: "<plataforma>/<rama>" -> commit.
  readonly platformHeads = new Map<string, string>();
  async fetchBranch(t: RemoteTarget, branch: string): Promise<FetchedBranch> {
    this.calls.push({ op: 'fetch', platform: t.platform, branch, remote: t.remote });
    const outcome = this.#answer(t, this.nextFetch[t.platform]);
    const commit = outcome.result === 'ok' ? (this.platformHeads.get(`${t.platform}/${branch}`) ?? null) : null;
    return { outcome, commit: commit as never };
  }
  async fetchTags(t: RemoteTarget): Promise<PushOutcome> {
    this.calls.push({ op: 'fetch', platform: t.platform, remote: t.remote });
    return this.#answer(t, this.nextFetch[t.platform]);
  }
  async listRemoteBranches(t: RemoteTarget) {
    const outcome = this.#answer(t, this.nextFetch[t.platform]);
    const branches = new Map<string, string>();
    for (const [key, sha] of this.platformHeads) {
      const [platform, ...rest] = key.split('/');
      if (platform === t.platform) branches.set(rest.join('/'), sha);
    }
    return { outcome, branches: outcome.result === 'ok' ? branches : new Map<string, string>() };
  }
  // Etiquetas de cada plataforma: "<plataforma>/<etiqueta>" -> objeto.
  readonly platformTags = new Map<string, string>();
  async listRemoteTags(t: RemoteTarget) {
    const outcome = this.#answer(t, this.nextFetch[t.platform]);
    const tags = new Map<string, string>();
    for (const [key, sha] of this.platformTags) {
      const [platform, ...rest] = key.split('/');
      if (platform === t.platform) tags.set(rest.join('/'), sha);
    }
    return { outcome, tags: outcome.result === 'ok' ? tags : new Map<string, string>() };
  }
  readonly deletes: string[] = [];
  async deleteRemoteRef(t: RemoteTarget, ref: string, expected: string): Promise<PushOutcome> {
    const [kind, ...rest] = ref.slice('refs/'.length).split('/');
    const map = kind === 'heads' ? this.platformHeads : this.platformTags;
    const key = `${t.platform}/${rest.join('/')}`;
    if (map.get(key) !== expected) return { platform: t.platform, result: 'rejected', detail: 'stale info' };
    const outcome = this.#answer(t, this.next[t.platform]);
    if (outcome.result === 'ok') {
      map.delete(key);
      this.deletes.push(`${t.platform}:${ref}`);
    }
    return outcome;
  }
  async fetchAll(t: RemoteTarget): Promise<PushOutcome> {
    this.calls.push({ op: 'fetch', platform: t.platform, remote: t.remote });
    const outcome = this.#answer(t, this.nextFetch[t.platform]);
    if (outcome.result === 'ok') this.onFetch();
    return outcome;
  }
  #answer(t: RemoteTarget, scripted: Scripted = 'ok'): PushOutcome {
    if (scripted === 'throw') throw new Error('explotó');
    return { platform: t.platform, result: scripted, detail: scripted === 'ok' ? 'Replicado.' : `detalle ${scripted}` };
  }
}

export class RecordingNotifier implements Notifier {
  readonly issues: SyncIssue[] = [];
  async syncIssue(issue: SyncIssue) {
    this.issues.push(issue);
  }
  readonly incidents: Incident[] = [];
  async incident(incident: Incident) {
    this.incidents.push(incident);
  }
}

// Canales de aviso de prueba: devuelve lo programado o falla.
export class FakeTester {
  results: string[] = [];
  failure: string | null = null;
  async test() {
    if (this.failure) throw new Error(this.failure);
    return this.results;
  }
}

// Repositorio de prueba para el explorador: una rama main con un commit, un README y una carpeta src.
export class MemoryBrowser implements RepositoryBrowser {
  readonly calls: string[] = [];
  async refs() {
    return [{ name: 'main', kind: 'branch' as const, commit: commitSha(SHA_A), date: '2026-01-01T00:00:00Z', subject: 'inicio', author: 'Ana' }];
  }
  async resolve(_name: string, ref: string) {
    this.calls.push(`resolve:${ref}`);
    return ref === 'main' || SHA_A.startsWith(ref) ? commitSha(SHA_A) : null;
  }
  async log(_name: string, _commit: string, options: { skip: number; limit: number; path: string }) {
    this.calls.push(`log:${options.skip}:${options.limit}:${options.path}`);
    return { commits: [{ sha: commitSha(SHA_A), subject: 'inicio', author: 'Ana', date: '2026-01-01T00:00:00Z' }], more: false };
  }
  async commit(_name: string, sha: string) {
    if (sha !== SHA_A) return null;
    return {
      info: { sha: commitSha(SHA_A), parents: [], author: 'Ana', email: 'ana@x', date: 'd', committer: 'Ana', committedAt: 'd', message: 'inicio' },
      files: [{ path: 'README.md', oldPath: null, status: 'A' as const, additions: 1, deletions: 0 }],
      patch: 'diff --git a/README.md b/README.md',
      truncated: false,
    };
  }
  async tree(_name: string, _commit: string, dir: string) {
    this.calls.push(`tree:${dir}`);
    if (dir === '') return [{ name: 'src', path: 'src', type: 'tree' as const, size: null }, { name: 'README.md', path: 'README.md', type: 'blob' as const, size: 6 }];
    if (dir === 'src') return [{ name: 'app.ts', path: 'src/app.ts', type: 'blob' as const, size: 3 }];
    return null;
  }
  async blob(_name: string, _commit: string, file: string) {
    this.calls.push(`blob:${file}`);
    if (file === 'README.md') return { size: 6, binary: false, text: '# Hola', truncated: false, lfs: null };
    if (file === 'src/app.ts') return { size: 3, binary: false, text: 'x()', truncated: false, lfs: null };
    return null;
  }
  async raw(_name: string, _commit: string, file: string) {
    return file === 'README.md' ? { size: 6, data: (async function* () { yield new TextEncoder().encode('# Hola'); })() } : null;
  }
}

export class MemoryActivityLog implements ActivityLog {
  readonly entries: ActivityEntry[] = [];
  async record(entry: ActivityEntry) {
    this.entries.push(entry);
  }
  async list(options: { mirror?: string | undefined; before?: Date | undefined; limit: number }) {
    return [...this.entries]
      .filter((e) => (options.mirror === undefined || e.mirror === options.mirror) && (!options.before || e.at < options.before))
      .sort((a, b) => b.at.getTime() - a.at.getTime())
      .slice(0, options.limit);
  }
}

// Disco de prueba: carpetas con proyectos y lo que tiene cada uno.
export class MemoryWorkspace implements LocalWorkspace {
  readonly projects = new Map<string, LocalProject>();
  readonly scans: string[][] = [];
  defaultRoots() {
    return ['/'];
  }
  async scan(roots: readonly string[], _maxDepth: number, onProgress?: (p: ScanProgress) => void) {
    this.scans.push([...roots]);
    onProgress?.({ scanned: this.projects.size, found: this.projects.size, current: '/' });
    return [...this.projects.keys()];
  }
  async inspect(dir: string) {
    return this.projects.get(dir) ?? null;
  }
  homeDir() {
    return '/casa';
  }
  readonly folders = new Set(['/casa', '/disco']);
  async clone(url: string, parent: string, folder: string) {
    if (!this.folders.has(parent)) throw new Error(`No existe la carpeta ${parent}.`);
    const dest = `${parent}/${folder}`;
    if (this.projects.has(dest)) throw new Error(`Ya existe ${dest}.`);
    this.add(dest, { origin: url });
    return dest;
  }
  async setRemote(dir: string, name: string, url: string) {
    const p = this.projects.get(dir)!;
    this.projects.set(dir, { ...p, remotes: [...p.remotes.filter((r) => r.name !== name), { name, url }] });
  }
  async renameRemote(dir: string, from: string, to: string) {
    const p = this.projects.get(dir)!;
    this.projects.set(dir, { ...p, remotes: p.remotes.map((r) => (r.name === from ? { ...r, name: to } : r)) });
  }
  readonly statuses = new Map<string, ProjectStatus>();
  readonly actions: string[] = [];
  async status(dir: string) {
    return this.statuses.get(dir) ?? { branch: 'main', upstream: 'origin/main', ahead: 0, behind: 0, changes: [], incoming: [], outgoing: [], offline: false };
  }
  async discardFile(dir: string, file: string) {
    const s = await this.status(dir);
    if (!s.changes.some((c) => c.file === file)) throw new Error(`${file} no tiene cambios.`);
    this.actions.push(`discard:${file}`);
    this.statuses.set(dir, { ...s, changes: s.changes.filter((c) => c.file !== file) });
  }
  async discardAll(dir: string) {
    this.actions.push('discard-all');
    this.statuses.set(dir, { ...(await this.status(dir)), changes: [] });
  }
  async ignoreLocally(dir: string, files: readonly string[]) {
    this.actions.push(`ignore:${files.join(',')}`);
    const s = await this.status(dir);
    this.statuses.set(dir, { ...s, changes: s.changes.filter((c) => !files.includes(c.file)) });
  }
  async pull(dir: string) {
    this.actions.push('pull');
    this.statuses.set(dir, { ...(await this.status(dir)), behind: 0, incoming: [] });
  }
  async commitAndPush(dir: string, message: string) {
    this.actions.push(`push:${message}`);
    this.statuses.set(dir, { ...(await this.status(dir)), changes: [], ahead: 0, outgoing: [] });
  }
  // La ventana para elegir carpeta: lo que "elige" el usuario ('unsupported': el sistema no la tiene).
  nextPick: string | null | 'unsupported' = null;
  // Carpetas sin git y sus archivos.
  readonly folderFiles = new Map<string, string[]>();
  rejectPush = false;
  async pickFolder() {
    if (this.nextPick === 'unsupported') throw new Error('sin ventana');
    return this.nextPick;
  }
  async openFolder(dir: string) {
    this.actions.push(`open:${dir}`);
  }
  async previewFolder(dir: string) {
    const base = { exists: true, isRepo: false, insideRepo: null as string | null, files: 0, sample: [] as string[], warnings: [] as string[], branch: null as string | null, remotes: [] as { name: string; url: string }[] };
    const project = this.projects.get(dir);
    if (project) return { ...base, isRepo: true, branch: project.branch, remotes: [...project.remotes] };
    const inside = [...this.projects.keys()].find((k) => dir.startsWith(`${k}/`));
    if (inside) return { ...base, insideRepo: inside };
    const files = this.folderFiles.get(dir);
    if (!files) return { ...base, exists: false };
    return { ...base, files: files.length, sample: files.slice(0, 8), warnings: files.includes('.env') ? ['.env puede llevar contraseñas'] : [] };
  }
  async initWithCommit(dir: string, message: string) {
    this.actions.push(`init:${message}`);
    this.add(dir, {});
  }
  async pushAll(_dir: string, remote: string) {
    this.actions.push(`push-all:${remote}`);
    if (this.rejectPush) throw new Error('Esta carpeta tiene una historia distinta de la del proyecto en Minigit.');
  }
  add(dir: string, remotes: Record<string, string>, branch: string | null = 'main') {
    this.projects.set(dir, { path: dir, name: dir.split('/').pop()!, remotes: Object.entries(remotes).map(([name, url]) => ({ name, url })), branch, userName: 'Ana', userEmail: 'ana@x' });
  }
}

// Identidades y claves en memoria.
export class MemoryIdentityStore implements LocalIdentityStore {
  global: GitIdentity = { name: 'Ana', email: 'ana@x' };
  readonly folders = new Map<string, GitIdentity>();
  readonly own = new Map<string, GitIdentity>();
  readonly keys: SshKey[] = [];
  readonly existing = new Set(['/casa', '/casa/trabajo', '/disco']);
  async globalIdentity() {
    return this.global;
  }
  async setGlobalIdentity(identity: GitIdentity) {
    this.global = identity;
  }
  async folderIdentities() {
    return [...this.folders].map(([folder, i]) => ({ folder, ...i }));
  }
  async setFolderIdentity(folder: string, identity: GitIdentity) {
    if (!this.existing.has(folder)) throw new Error(`No existe la carpeta ${folder}.`);
    this.folders.set(folder, identity);
  }
  async removeFolderIdentity(folder: string) {
    if (!this.folders.delete(folder)) throw new Error(`No hay una identidad para ${folder}.`);
  }
  async projectIdentity(dir: string) {
    return this.own.get(dir) ?? { name: '', email: '' };
  }
  async setProjectIdentity(dir: string, identity: GitIdentity) {
    this.own.set(dir, identity);
  }
  async sshKeys() {
    return this.keys;
  }
  async createSshKey(alias: string, host: string, comment: string) {
    if (this.keys.some((k) => k.alias === alias)) throw new Error(`Ya hay un alias ${alias}.`);
    const key = { alias, host, keyFile: `/casa/.ssh/id_ed25519_minigit_${alias}`, publicKey: `ssh-ed25519 AAAA${alias} ${comment}` };
    this.keys.push(key);
    return key;
  }
  async removeSshKey(alias: string) {
    const i = this.keys.findIndex((k) => k.alias === alias);
    if (i < 0) throw new Error(`No hay una clave con el alias ${alias}.`);
    this.keys.splice(i, 1);
  }
  async testSshKey(alias: string) {
    if (!this.keys.some((k) => k.alias === alias)) throw new Error(`No hay una clave con el alias ${alias}.`);
    return { ok: alias !== 'mala', message: alias === 'mala' ? 'Permission denied (publickey).' : 'Hi ana! You have successfully authenticated.' };
  }
}

// Cuentas configurables en memoria: cada cuenta guardada es un conector "<familia>[-<cuenta>]".
export class MemoryConnectorSetup implements ConnectorSetup {
  on = true;
  readonly saved = new Map<string, Record<string, string>>();
  failNext: string | null = null;
  enabled() {
    return this.on;
  }
  async protection() {
    return this.saved.size ? 'memoria' : null;
  }
  problem() {
    return this.unreadable;
  }
  // Simula credenciales guardadas que no se pueden leer.
  unreadable: string | null = null;
  blocked() {
    return this.unreadable;
  }
  async reset() {
    this.saved.clear();
    this.unreadable = null;
  }
  // Direcciones que se pidió seguir aceptando en cada guardado.
  readonly kept: string[][] = [];
  families() {
    return [
      {
        id: 'uno',
        label: 'UNO',
        help: '',
        defaultHost: 'uno.example',
        tokenPage: 'https://{host}/tokens',
        tokenSteps: ['Crea el token'],
        fields: [
          { key: 'TOKEN', label: 'Token', kind: 'secret' as const, required: true, placeholder: '', help: '' },
          { key: 'URL', label: 'Servidor', kind: 'url' as const, required: false, placeholder: '', help: '' },
          { key: 'USER', label: 'Usuario', kind: 'text' as const, required: false, placeholder: '', help: '' },
        ],
      },
    ];
  }
  async accounts() {
    return [...this.saved].map(([id, values]) => {
      const [family, account = null] = id.split('/');
      return {
        family: family!,
        account: account || null,
        connector: account ? `${family}-${account}` : family!,
        values: Object.fromEntries(Object.entries(values).filter(([k]) => k !== 'TOKEN')),
        secretsSet: 'TOKEN' in values ? ['TOKEN'] : [],
      };
    });
  }
  async save(family: string, account: string | null, values: Readonly<Record<string, string>>, keep: readonly string[]) {
    this.kept.push([...keep]);
    if (values['URL'] && keep.some((r) => !r.startsWith(values['URL']!))) throw new Error('Con ese servidor, los espejos que usan esta cuenta dejarían de funcionar.');
    if (this.failNext) {
      const m = this.failNext;
      this.failNext = null;
      throw new Error(m);
    }
    const id = `${family}/${account ?? ''}`;
    const next = { ...(this.saved.get(id) ?? {}) };
    for (const [k, v] of Object.entries(values)) {
      if (v === '') delete next[k];
      else next[k] = v;
    }
    this.saved.set(id, next);
    return account ? `${family}-${account}` : family;
  }
  async remove(family: string, account: string | null) {
    this.saved.delete(`${family}/${account ?? ''}`);
  }
}

export class MemoryHiddenRepositories implements HiddenRepositories {
  readonly remotes = new Set<string>();
  async list() {
    return [...this.remotes];
  }
  async set(remotes: readonly string[], hidden: boolean) {
    for (const r of remotes) {
      if (hidden) this.remotes.add(r);
      else this.remotes.delete(r);
    }
  }
}

export class FixedClock implements Clock {
  current = new Date('2026-01-01T10:00:00Z');
  now() {
    return new Date(this.current);
  }
}

export const TARGETS = [
  { platform: 'uno', remote: 'https://uno.example/u/proyecto.git' },
  { platform: 'dos', remote: 'https://dos.example/u/proyecto.git' },
  { platform: 'tres', remote: 'https://tres.example/u/proyecto.git' },
];

export function createTestApp() {
  const catalog = new MemoryCatalog();
  const records = new MemoryRecords();
  const repositories = new MemoryRepositories();
  const connectors = new MemoryConnectors();
  const git = new ScriptedGit();
  const notifier = new RecordingNotifier();
  const clock = new FixedClock();
  const lock = new KeyedLock();
  git.onFetch = () => {
    repositories.branches = [...repositories.remoteBranches];
  };
  const sync = { catalog, records, repositories, git, connectors, notifier, clock, lock };
  const pushChange = new PushChangeUseCase(sync);
  const pushTags = new PushTagsUseCase(sync);
  const secrets = new MemoryWebhookSecrets();
  const puller = new PlatformPuller({ repositories, git, connectors, notifier, lock, pushChange, pushTags });
  const receiveWebhook = new ReceiveWebhookUseCase({ catalog, records, connectors, notifier, secrets, puller });
  const retryPending = new RetryPendingUseCase(sync);
  const syncMirror = new SyncMirrorUseCase({ catalog, records, repositories, pushChange });
  const api = new FakePlatformApi();
  const baseUrl = 'https://minigit.example';
  const registerMirror = new RegisterMirrorUseCase({ catalog, repositories, connectors, clock, lock });
  const configureWebhooks = new ConfigureWebhooksUseCase({ catalog, connectors, secrets, api, baseUrl });
  const manage = { catalog, records, repositories, connectors, secrets, api, lock, pushChange, baseUrl };
  const tester = new FakeTester();
  const reconcile = new ReconcileUseCase({ catalog, records, repositories, git, clock, retryPending, syncMirror, puller });
  const listMirrors = new ListMirrorsUseCase({ catalog, records, repositories, connectors });
  const browser = new MemoryBrowser();
  const createMirror = new CreateMirrorUseCase({ catalog, connectors, api, registerMirror, configureWebhooks, baseUrl });
  const migrateMirror = new MigrateMirrorUseCase(sync);
  const activity = new MemoryActivityLog();
  const workspace = new MemoryWorkspace();
  const identity = new MemoryIdentityStore();
  const setup = new MemoryConnectorSetup();
  const localProjects = new LocalProjectsUseCase({ enabled: true, workspace, catalog, repositories, connectors, clock, roots: ['/disco'] });
  const raw: Minigit = {
    listConnectors: new ListConnectorsUseCase({ connectors }),
    registerMirror,
    listMirrors,
    getMirror: new GetMirrorUseCase({ catalog, records, repositories, connectors }),
    pushChange,
    retryPending,
    previewResolution: new PreviewResolutionUseCase(sync),
    resolveDivergence: new ResolveDivergenceUseCase(sync),
    previewRefDeletion: new PreviewRefDeletionUseCase(sync),
    deleteRef: new DeleteRefUseCase(sync),
    migrateMirror,
    pushTags,
    recoverInterrupted: new RecoverInterruptedUseCase({ catalog, records, repositories }),
    syncMirror,
    receiveWebhook,
    getWebhooks: new GetWebhooksUseCase({ catalog, connectors, secrets, baseUrl }),
    createMirror,
    configureWebhooks,
    editMirror: new EditMirrorUseCase(manage),
    renameMirror: new RenameMirrorUseCase(manage),
    deleteMirror: new DeleteMirrorUseCase(manage),
    testNotifications: new TestNotificationsUseCase({ tester }),
    reconcile,
    getOverview: new GetOverviewUseCase({ listMirrors, records, catalog, connectors, reconcile }),
    listActivity: new ListActivityUseCase({ log: activity, catalog, records, connectors }),
    localProjects,
    accountSetup: new AccountSetupUseCase({ setup, catalog, api }),
    localIdentity: new LocalIdentityUseCase({ enabled: true, store: identity, workspace, projects: localProjects, connectors, api, machine: 'portátil' }),
    explore: new ExploreRepositoryUseCase({ catalog, repositories, browser }),
    listAccounts: new ListAccountsUseCase({ connectors, api: api }),
    listPlatformRepositories: new ListPlatformRepositoriesUseCase({ catalog, connectors, api: api }),
    adoptRepository: new AdoptRepositoryUseCase({ createMirror, migrateMirror }),
    projects: new ProjectsUseCase({
      // A través de la app: lo que se cambia queda en la actividad.
      listAccounts: { execute: () => app.listAccounts.execute() },
      listRepositories: { execute: (input) => app.listPlatformRepositories.execute(input) },
      listMirrors: { execute: () => app.listMirrors.execute() },
      localProjects,
      repositorySettings: { get: (input) => app.repositorySettings.get(input), update: (input) => app.repositorySettings.update(input) },
      connectors,
      api,
      clock,
      hidden: new MemoryHiddenRepositories(),
      local: true,
    }),
    adoptBatch: new AdoptBatchUseCase({ adopt: { execute: (input) => app.adoptRepository.execute(input) }, migrate: { execute: (input) => app.migrateMirror.execute(input) }, records, catalog, connectors, clock }),
    issues: new IssuesUseCase({ catalog, connectors, api: api }),
    collaborators: new CollaboratorsUseCase({ catalog, connectors, api: api }),
    repositorySettings: new RepositorySettingsUseCase({ catalog, connectors, api: api, repositories, lock }),
  };
  const app = withActivity(raw, activity, clock, connectors);
  return { app, activity, workspace, identity, setup, catalog, records, repositories, connectors, git, notifier, clock, secrets, receiveWebhook, api, tester, browser };
}
