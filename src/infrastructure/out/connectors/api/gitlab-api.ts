import type { CreatedRepository, RepositoryRequest, WebhookRequest } from '../../../../application/ports/out/platform-api.ts';
import type { AccountInfo, Collaborator, Invitation, IssueSummary, Permission, PullRequestSummary, RemoteRepository, RepositoryPatch, RepositorySettings } from '../../../../application/ports/out/platform-api.ts';
import { ApiError, encode, repositoryPath, rest, type PlatformApiClient, type RestOptions, restList, text } from './rest.ts';

interface Project {
  http_url_to_repo: string;
}
interface Hook {
  id: number;
  url?: string;
}

// API REST de GitLab (v4): https://docs.gitlab.com/api/
export class GitlabApi implements PlatformApiClient {
  readonly #options: RestOptions;

  constructor(options: { base: string; token: string }) {
    this.#options = {
      base: options.base.replace(/\/+$/, ''),
      token: options.token,
      label: 'GitLab',
      headers: { 'PRIVATE-TOKEN': options.token, Accept: 'application/json' },
    };
  }

  async account(): Promise<AccountInfo> {
    const user = await rest<{ username: string; name: string | null }>(this.#options, 'GET', '/user');
    return { login: user.username, name: text(user.name) || user.username };
  }

  // GET /projects?membership=true: los proyectos de los que es miembro, por última actividad.
  async listRepositories(limit: number): Promise<RemoteRepository[]> {
    const projects = await restList<Record<string, any>>(this.#options, '/projects?membership=true&order_by=last_activity_at&sort=desc&per_page=100', limit);
    return projects.map((p) => ({
      fullName: text(p['path_with_namespace']),
      name: text(p['path']),
      owner: text(p['namespace']?.full_path),
      private: p['visibility'] !== 'public',
      description: text(p['description']),
      remote: text(p['http_url_to_repo']),
      webUrl: text(p['web_url']),
      updatedAt: text(p['last_activity_at']),
      defaultBranch: text(p['default_branch']) || null,
      archived: p['archived'] === true,
    }));
  }

  async repositorySettings(remote: string): Promise<RepositorySettings> {
    return projectSettings(await rest<Record<string, any>>(this.#options, 'GET', `/projects/${encode(repositoryPath(remote))}`));
  }

  // PUT /projects/:id para los datos; archivar y desarchivar tienen su propia ruta. Un proyecto archivado no
  // admite cambios: primero se desarchiva (si se pide) y se archiva al final. Renombrar cambia nombre y ruta.
  async updateRepository(remote: string, patch: RepositoryPatch): Promise<RepositorySettings> {
    let id = encode(repositoryPath(remote));
    let result: Record<string, any> | null = null;
    if (patch.archived === false) result = await rest(this.#options, 'POST', `/projects/${id}/unarchive`);
    const body: Record<string, unknown> = {};
    if (patch.name !== undefined) Object.assign(body, { name: patch.name, path: patch.name });
    if (patch.description !== undefined) body['description'] = patch.description;
    if (patch.private !== undefined) body['visibility'] = patch.private ? 'private' : 'public';
    if (patch.defaultBranch !== undefined) body['default_branch'] = patch.defaultBranch;
    if (Object.keys(body).length > 0) {
      result = await rest<Record<string, any>>(this.#options, 'PUT', `/projects/${id}`, body);
      id = encode(text(result['path_with_namespace']));
    }
    if (patch.archived === true) result = await rest(this.#options, 'POST', `/projects/${id}/archive`);
    return result ? projectSettings(result) : this.repositorySettings(remote);
  }

  // Miembros directos del proyecto. GitLab da acceso directamente a un usuario que ya existe.
  async collaborators(remote: string): Promise<{ members: Collaborator[]; invitations: Invitation[] }> {
    const members = await restList<Record<string, any>>(this.#options, `/projects/${encode(repositoryPath(remote))}/members?per_page=100`, 500);
    return { members: members.map((m) => ({ login: text(m['username']), name: text(m['name']) || text(m['username']), permission: levelOf(m['access_level']) })), invitations: [] };
  }

  // Niveles de acceso: 20 Reporter (leer), 30 Developer (escribir), 40 Maintainer (administrar).
  async addCollaborator(remote: string, login: string, permission: Permission): Promise<'added' | 'invited'> {
    const access_level = permission === 'admin' ? 40 : permission === 'write' ? 30 : 20;
    await rest(this.#options, 'POST', `/projects/${encode(repositoryPath(remote))}/members`, { username: login, access_level });
    return 'added';
  }

  async removeCollaborator(remote: string, login: string): Promise<void> {
    const project = encode(repositoryPath(remote));
    const found = await rest<Record<string, any>[]>(this.#options, 'GET', `/projects/${project}/members?query=${encode(login)}`);
    const member = found.find((m) => text(m['username']).toLowerCase() === login.toLowerCase());
    if (!member) throw new ApiError(404, `${login} no es miembro directo del proyecto.`);
    await rest(this.#options, 'DELETE', `/projects/${project}/members/${encode(String(member['id']))}`);
  }

  // Añade una clave SSH pública a la cuenta del token (POST /user/keys en las tres).
  async addSshKey(title: string, key: string): Promise<void> {
    await rest(this.#options, 'POST', '/user/keys', { title, key });
  }

  async cancelInvitation(): Promise<void> {
    throw new ApiError(0, 'GitLab da acceso directamente a los usuarios: no hay invitación que cancelar.');
  }

  // GitLab llama "opened" a lo abierto, y las issues se identifican por su iid dentro del proyecto.
  async issues(remote: string, state: 'open' | 'closed', limit: number): Promise<IssueSummary[]> {
    const items = await restList<Record<string, any>>(this.#options, `/projects/${encode(repositoryPath(remote))}/issues?state=${state === 'open' ? 'opened' : 'closed'}&order_by=updated_at&per_page=100`, limit);
    return items.map(gitlabIssue);
  }

  async createIssue(remote: string, issue: { title: string; body: string }): Promise<IssueSummary> {
    return gitlabIssue(await rest<Record<string, any>>(this.#options, 'POST', `/projects/${encode(repositoryPath(remote))}/issues`, { title: issue.title, description: issue.body }));
  }

  async setIssueState(remote: string, number: number, state: 'open' | 'closed'): Promise<void> {
    await rest(this.#options, 'PUT', `/projects/${encode(repositoryPath(remote))}/issues/${number}`, { state_event: state === 'closed' ? 'close' : 'reopen' });
  }

  // Merge requests. "closed" en GitLab no incluye las fusionadas: para las cerradas se piden todas y se quitan las abiertas.
  async pullRequests(remote: string, state: 'open' | 'closed', limit: number): Promise<PullRequestSummary[]> {
    const query = state === 'open' ? 'opened' : 'all';
    const items = await restList<Record<string, any>>(this.#options, `/projects/${encode(repositoryPath(remote))}/merge_requests?state=${query}&order_by=updated_at&per_page=100`, state === 'open' ? limit : limit * 3);
    return items
      .filter((m) => (state === 'open' ? m['state'] === 'opened' : m['state'] !== 'opened'))
      .slice(0, limit)
      .map((m) => ({
        number: Number(m['iid']),
        title: text(m['title']),
        author: text(m['author']?.username),
        state: m['state'] === 'merged' ? 'merged' : m['state'] === 'opened' ? 'open' : 'closed',
        draft: m['draft'] === true || m['work_in_progress'] === true,
        source: text(m['source_branch']),
        target: text(m['target_branch']),
        createdAt: text(m['created_at']),
        webUrl: text(m['web_url']),
      }));
  }

  async createRepository(request: RepositoryRequest): Promise<CreatedRepository> {
    const owner = request.owner ?? (await rest<{ username: string }>(this.#options, 'GET', '/user')).username;
    const namespace = request.owner ? (await rest<{ id: number }>(this.#options, 'GET', `/namespaces/${encode(request.owner)}`)).id : null;
    try {
      const project = await rest<Project>(this.#options, 'POST', '/projects', {
        name: request.name,
        path: request.name,
        description: request.description,
        visibility: request.private ? 'private' : 'public',
        ...(namespace === null ? {} : { namespace_id: namespace }),
      });
      return { remote: project.http_url_to_repo, created: true };
    } catch (error) {
      // 400 "has already been taken": ya existe.
      if (!(error instanceof ApiError) || error.status !== 400 || !/already been taken/i.test(error.message)) throw error;
      const existing = await rest<Project>(this.#options, 'GET', `/projects/${encode(`${owner}/${request.name}`)}`);
      return { remote: existing.http_url_to_repo, created: false };
    }
  }

  async ensureWebhook(request: WebhookRequest): Promise<'created' | 'updated'> {
    const project = encode(repositoryPath(request.remote));
    const hooks = await rest<Hook[]>(this.#options, 'GET', `/projects/${project}/hooks?per_page=100`);
    // El token viaja tal cual en X-Gitlab-Token, que es lo que verifica el conector de GitLab.
    const hook = { url: request.url, token: request.secret, push_events: true, tag_push_events: true, enable_ssl_verification: true };
    const existing = hooks.find((h) => h.url === request.url);
    if (existing) {
      await rest(this.#options, 'PUT', `/projects/${project}/hooks/${existing.id}`, hook);
      return 'updated';
    }
    await rest(this.#options, 'POST', `/projects/${project}/hooks`, hook);
    return 'created';
  }

  async removeWebhook(request: { remote: string; url: string }): Promise<'removed' | 'absent'> {
    const project = encode(repositoryPath(request.remote));
    const hooks = await rest<Hook[]>(this.#options, 'GET', `/projects/${project}/hooks?per_page=100`);
    const existing = hooks.filter((h) => h.url === request.url);
    for (const h of existing) await rest(this.#options, 'DELETE', `/projects/${project}/hooks/${h.id}`);
    return existing.length ? 'removed' : 'absent';
  }
}

function projectSettings(p: Record<string, any>): RepositorySettings {
  return {
    name: text(p['path']),
    fullName: text(p['path_with_namespace']),
    private: p['visibility'] !== 'public',
    description: text(p['description']),
    archived: p['archived'] === true,
    defaultBranch: text(p['default_branch']) || null,
    webUrl: text(p['web_url']),
    remote: text(p['http_url_to_repo']),
  };
}

function levelOf(level: unknown): Permission | null {
  const n = Number(level);
  return !Number.isFinite(n) ? null : n >= 40 ? 'admin' : n >= 30 ? 'write' : 'read';
}

function gitlabIssue(i: Record<string, any>): IssueSummary {
  return {
    number: Number(i['iid']),
    title: text(i['title']),
    author: text(i['author']?.username),
    state: i['state'] === 'closed' ? 'closed' : 'open',
    comments: Number(i['user_notes_count']) || 0,
    labels: Array.isArray(i['labels']) ? i['labels'].map((l: unknown) => text(typeof l === 'string' ? l : (l as any)?.name)).filter(Boolean) : [],
    createdAt: text(i['created_at']),
    updatedAt: text(i['updated_at']),
    webUrl: text(i['web_url']),
  };
}
