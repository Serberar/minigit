import type { CreatedRepository, RepositoryRequest, WebhookRequest } from '../../../../application/ports/out/platform-api.ts';
import type { AccountInfo, Collaborator, Invitation, IssueSummary, Permission, PullRequestSummary, RemoteRepository, RepositoryPatch, RepositorySettings } from '../../../../application/ports/out/platform-api.ts';
import { ApiError, encode, repositoryPath, rest, type PlatformApiClient, type RestOptions, restList, text } from './rest.ts';

interface Repo {
  clone_url: string;
}
interface Hook {
  id: number;
  config?: { url?: string };
}

// API REST de Forgejo (v1, compatible con Gitea): https://forgejo.org/docs/latest/user/api-usage/
export class ForgejoApi implements PlatformApiClient {
  readonly #options: RestOptions;

  constructor(options: { base: string; token: string }) {
    this.#options = {
      base: options.base.replace(/\/+$/, ''),
      token: options.token,
      label: 'Forgejo',
      headers: { Authorization: `token ${options.token}`, Accept: 'application/json' },
    };
  }

  async account(): Promise<AccountInfo> {
    const user = await rest<{ login: string; full_name: string | null }>(this.#options, 'GET', '/user');
    return { login: user.login, name: text(user.full_name) || user.login };
  }

  // GET /user/repos (páginas de 50, el máximo habitual de Forgejo).
  async listRepositories(limit: number): Promise<RemoteRepository[]> {
    const repos = await restList<Record<string, any>>(this.#options, '/user/repos?limit=50', limit);
    return repos.map((r) => ({
      fullName: text(r['full_name']),
      name: text(r['name']),
      owner: text(r['owner']?.login),
      private: r['private'] === true,
      description: text(r['description']),
      remote: text(r['clone_url']),
      webUrl: text(r['html_url']),
      updatedAt: text(r['updated_at']),
      defaultBranch: text(r['default_branch']) || null,
      archived: r['archived'] === true,
    }));
  }

  async repositorySettings(remote: string): Promise<RepositorySettings> {
    return settingsOf(await rest<Record<string, any>>(this.#options, 'GET', `/repos/${repositoryPath(remote).split('/').map(encode).join('/')}`));
  }

  // PATCH /repos/{owner}/{repo}: solo cambia los campos enviados. Un repositorio archivado no admite cambios,
  // así que primero se desarchiva (si se pide) y se archiva al final.
  async updateRepository(remote: string, patch: RepositoryPatch): Promise<RepositorySettings> {
    let path = `/repos/${repositoryPath(remote).split('/').map(encode).join('/')}`;
    let result: Record<string, any> | null = null;
    if (patch.archived === false) result = await rest(this.#options, 'PATCH', path, { archived: false });
    const body: Record<string, unknown> = {};
    if (patch.name !== undefined) body['name'] = patch.name;
    if (patch.description !== undefined) body['description'] = patch.description;
    if (patch.private !== undefined) body['private'] = patch.private;
    if (patch.defaultBranch !== undefined) body['default_branch'] = patch.defaultBranch;
    if (Object.keys(body).length > 0) {
      result = await rest<Record<string, any>>(this.#options, 'PATCH', path, body);
      path = `/repos/${text(result['full_name']).split('/').map(encode).join('/')}`;
    }
    if (patch.archived === true) result = await rest(this.#options, 'PATCH', path, { archived: true });
    return result ? settingsOf(result) : this.repositorySettings(remote);
  }

  // Forgejo da acceso directamente (sin invitaciones). El listado no dice el permiso de cada uno.
  async collaborators(remote: string): Promise<{ members: Collaborator[]; invitations: Invitation[] }> {
    const members = await restList<Record<string, any>>(this.#options, `${this.#repo(remote)}/collaborators?limit=50`, 500);
    return { members: members.map((m) => ({ login: text(m['login']), name: text(m['full_name']) || text(m['login']), permission: null })), invitations: [] };
  }

  async addCollaborator(remote: string, login: string, permission: Permission): Promise<'added' | 'invited'> {
    await rest(this.#options, 'PUT', `${this.#repo(remote)}/collaborators/${encode(login)}`, { permission });
    return 'added';
  }

  async removeCollaborator(remote: string, login: string): Promise<void> {
    await rest(this.#options, 'DELETE', `${this.#repo(remote)}/collaborators/${encode(login)}`);
  }

  // Añade una clave SSH pública a la cuenta del token (POST /user/keys en las tres).
  async addSshKey(title: string, key: string): Promise<void> {
    await rest(this.#options, 'POST', '/user/keys', { title, key });
  }

  async cancelInvitation(): Promise<void> {
    throw new ApiError(0, 'Forgejo no usa invitaciones: el acceso se da directamente.');
  }

  async issues(remote: string, state: 'open' | 'closed', limit: number): Promise<IssueSummary[]> {
    const items = await restList<Record<string, any>>(this.#options, `${this.#repo(remote)}/issues?state=${state}&type=issues&limit=50`, limit);
    return items.map(issueOf);
  }

  async createIssue(remote: string, issue: { title: string; body: string }): Promise<IssueSummary> {
    return issueOf(await rest<Record<string, any>>(this.#options, 'POST', `${this.#repo(remote)}/issues`, { title: issue.title, body: issue.body }));
  }

  async setIssueState(remote: string, number: number, state: 'open' | 'closed'): Promise<void> {
    await rest(this.#options, 'PATCH', `${this.#repo(remote)}/issues/${number}`, { state });
  }

  async pullRequests(remote: string, state: 'open' | 'closed', limit: number): Promise<PullRequestSummary[]> {
    const items = await restList<Record<string, any> | null>(this.#options, `${this.#repo(remote)}/pulls?state=${state}&limit=50`, limit);
    return items
      .filter((p): p is Record<string, any> => p !== null)
      .map((p) => ({
        number: Number(p['number']),
        title: text(p['title']),
        author: text(p['user']?.login),
        state: p['merged'] === true ? 'merged' : p['state'] === 'open' ? 'open' : 'closed',
        draft: p['draft'] === true,
        source: text(p['head']?.ref),
        target: text(p['base']?.ref),
        createdAt: text(p['created_at']),
        webUrl: text(p['html_url']),
      }));
  }

  #repo(remote: string): string {
    return `/repos/${repositoryPath(remote).split('/').map(encode).join('/')}`;
  }

  async createRepository(request: RepositoryRequest): Promise<CreatedRepository> {
    const login = (await rest<{ login: string }>(this.#options, 'GET', '/user')).login;
    const owner = request.owner ?? login;
    const path = owner.toLowerCase() === login.toLowerCase() ? '/user/repos' : `/orgs/${encode(owner)}/repos`;
    try {
      const repo = await rest<Repo>(this.#options, 'POST', path, {
        name: request.name,
        private: request.private,
        description: request.description,
        auto_init: false,
      });
      return { remote: repo.clone_url, created: true };
    } catch (error) {
      // 409: ya existe un repositorio con ese nombre.
      if (!(error instanceof ApiError) || error.status !== 409) throw error;
      const existing = await rest<Repo>(this.#options, 'GET', `/repos/${encode(owner)}/${encode(request.name)}`);
      return { remote: existing.clone_url, created: false };
    }
  }

  async ensureWebhook(request: WebhookRequest): Promise<'created' | 'updated'> {
    const repo = repositoryPath(request.remote).split('/').map(encode).join('/');
    const hooks = await rest<Hook[]>(this.#options, 'GET', `/repos/${repo}/hooks`);
    const config = { url: request.url, content_type: 'json', secret: request.secret };
    const existing = hooks.find((h) => h.config?.url === request.url);
    if (existing) {
      await rest(this.#options, 'PATCH', `/repos/${repo}/hooks/${existing.id}`, { active: true, events: ['push'], config });
      return 'updated';
    }
    await rest(this.#options, 'POST', `/repos/${repo}/hooks`, { type: 'forgejo', active: true, events: ['push'], config });
    return 'created';
  }

  async removeWebhook(request: { remote: string; url: string }): Promise<'removed' | 'absent'> {
    const repo = repositoryPath(request.remote).split('/').map(encode).join('/');
    const hooks = await rest<Hook[]>(this.#options, 'GET', `/repos/${repo}/hooks`);
    const existing = hooks.filter((h) => h.config?.url === request.url);
    for (const h of existing) await rest(this.#options, 'DELETE', `/repos/${repo}/hooks/${h.id}`);
    return existing.length ? 'removed' : 'absent';
  }
}

function settingsOf(r: Record<string, any>): RepositorySettings {
  return {
    name: text(r['name']),
    fullName: text(r['full_name']),
    private: r['private'] === true,
    description: text(r['description']),
    archived: r['archived'] === true,
    defaultBranch: text(r['default_branch']) || null,
    webUrl: text(r['html_url']),
    remote: text(r['clone_url']),
  };
}

function issueOf(i: Record<string, any>): IssueSummary {
  return {
    number: Number(i['number']),
    title: text(i['title']),
    author: text(i['user']?.login),
    state: i['state'] === 'closed' ? 'closed' : 'open',
    comments: Number(i['comments']) || 0,
    labels: Array.isArray(i['labels']) ? i['labels'].map((l: any) => text(typeof l === 'string' ? l : l?.name)).filter(Boolean) : [],
    createdAt: text(i['created_at']),
    updatedAt: text(i['updated_at']),
    webUrl: text(i['html_url']),
  };
}
