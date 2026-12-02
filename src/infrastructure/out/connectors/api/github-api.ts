import type { CreatedRepository, RepositoryRequest } from '../../../../application/ports/out/platform-api.ts';
import type { AccountInfo, Collaborator, Invitation, IssueSummary, Permission, PullRequestSummary, RemoteRepository, RepositoryPatch, RepositorySettings, TokenPermissions } from '../../../../application/ports/out/platform-api.ts';
import { ApiError, deleteOrMissing, encode, missingFrom, restWithHeaders, repositoryPath, rest, restList, text, type PlatformApiClient, type RestOptions } from './rest.ts';

interface Repo {
  clone_url: string;
}

// Los permisos de un token clásico que usa Minigit.
const GITHUB_SCOPES = [
  { name: 'repo', why: 'Sin él no puede leer ni subir tu código, crear repositorios ni cambiar sus ajustes.', feature: null },
  { name: 'workflow', why: 'Sin él, GitHub rechaza los cambios en .github/workflows y esos cambios no se replican.', feature: null },
  { name: 'delete_repo', why: 'Hace falta para Borrar repositorios desde Minigit.', feature: 'delete' },
] as const;

// API REST de GitHub: https://docs.github.com/en/rest
export class GithubApi implements PlatformApiClient {
  readonly #options: RestOptions;

  constructor(options: { base: string; token: string }) {
    this.#options = {
      base: options.base.replace(/\/+$/, ''),
      token: options.token,
      label: 'GitHub',
      headers: {
        Authorization: `Bearer ${options.token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2026-03-10',
      },
    };
  }

  async account(): Promise<AccountInfo> {
    const user = await rest<{ login: string; name: string | null }>(this.#options, 'GET', '/user');
    return { login: user.login, name: text(user.name) || user.login };
  }

  // Un token clásico dice sus permisos en la cabecera X-OAuth-Scopes de cualquier respuesta. Uno de grano fino
  // no la trae: entonces no se puede saber (null).
  async tokenPermissions(): Promise<TokenPermissions | null> {
    const { headers } = await restWithHeaders(this.#options, 'GET', '/user');
    const scopes = headers.get('x-oauth-scopes');
    if (scopes === null) return null;
    return missingFrom(GITHUB_SCOPES, scopes.split(','), (names) =>
      `En GitHub: tu foto, Settings, Developer settings, Personal access tokens, Tokens (classic). Pulsa el token de Minigit, marca ${names} y pulsa "Update token". El token sigue siendo el mismo: no hace falta cambiar nada en Minigit.`,
    );
  }

  // GET /user/repos: los propios, en los que colabora y los de sus organizaciones; los más recientes primero.
  async listRepositories(limit: number): Promise<RemoteRepository[]> {
    const repos = await restList<Record<string, any>>(this.#options, '/user/repos?per_page=100&sort=updated&affiliation=owner,collaborator,organization_member', limit);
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

  // DELETE /repos/{owner}/{repo}: pide administrar el repositorio y, en un token clásico, el permiso delete_repo.
  async deleteRepository(remote: string): Promise<'deleted' | 'missing'> {
    try {
      return await deleteOrMissing(this.#options, this.#repo(remote));
    } catch (error) {
      if (error instanceof ApiError && error.status === 403) {
        throw new ApiError(403, 'GitHub no deja borrarlo: al token le falta el permiso delete_repo (en un token de grano fino, Administration con escritura). Crea uno nuevo con ese permiso y ponlo en Cuentas.');
      }
      throw error;
    }
  }

  // Colaboradores directos e invitaciones pendientes.
  async collaborators(remote: string): Promise<{ members: Collaborator[]; invitations: Invitation[] }> {
    const repo = this.#repo(remote);
    const [members, invitations] = await Promise.all([
      restList<Record<string, any>>(this.#options, `${repo}/collaborators?affiliation=direct&per_page=100`, 500),
      restList<Record<string, any>>(this.#options, `${repo}/invitations?per_page=100`, 500),
    ]);
    const level = (p: Record<string, boolean> | undefined): Permission | null =>
      !p ? null : p['admin'] ? 'admin' : p['push'] || p['maintain'] ? 'write' : 'read';
    const named = (x: unknown): Permission | null => (x === 'admin' ? 'admin' : x === 'write' || x === 'maintain' ? 'write' : x ? 'read' : null);
    return {
      members: members.map((m) => ({ login: text(m['login']), name: text(m['login']), permission: level(m['permissions']) })),
      invitations: invitations.map((i) => ({ id: String(i['id']), login: text(i['invitee']?.login) || text(i['invitee']?.email) || '?', permission: named(i['permissions']) })),
    };
  }

  // PUT /repos/{owner}/{repo}/collaborators/{usuario}: 201 crea una invitación, 204 si ya tenía acceso.
  async addCollaborator(remote: string, login: string, permission: Permission): Promise<'added' | 'invited'> {
    const body = { permission: permission === 'admin' ? 'admin' : permission === 'write' ? 'push' : 'pull' };
    const created = await rest<Record<string, unknown> | null>(this.#options, 'PUT', `${this.#repo(remote)}/collaborators/${encode(login)}`, body);
    return created && created['id'] !== undefined ? 'invited' : 'added';
  }

  async removeCollaborator(remote: string, login: string): Promise<void> {
    await rest(this.#options, 'DELETE', `${this.#repo(remote)}/collaborators/${encode(login)}`);
  }

  async cancelInvitation(remote: string, id: string): Promise<void> {
    await rest(this.#options, 'DELETE', `${this.#repo(remote)}/invitations/${encode(id)}`);
  }

  // La API de issues también devuelve las pull requests (llevan "pull_request"): se quitan.
  async issues(remote: string, state: 'open' | 'closed', limit: number): Promise<IssueSummary[]> {
    const items = await restList<Record<string, any>>(this.#options, `${this.#repo(remote)}/issues?state=${state}&sort=updated&per_page=100`, limit * 2);
    return items.filter((i) => !i['pull_request']).slice(0, limit).map(issueOf);
  }

  async createIssue(remote: string, issue: { title: string; body: string }): Promise<IssueSummary> {
    return issueOf(await rest<Record<string, any>>(this.#options, 'POST', `${this.#repo(remote)}/issues`, { title: issue.title, ...(issue.body ? { body: issue.body } : {}) }));
  }

  async setIssueState(remote: string, number: number, state: 'open' | 'closed'): Promise<void> {
    await rest(this.#options, 'PATCH', `${this.#repo(remote)}/issues/${number}`, state === 'closed' ? { state, state_reason: 'completed' } : { state });
  }

  async pullRequests(remote: string, state: 'open' | 'closed', limit: number): Promise<PullRequestSummary[]> {
    const items = await restList<Record<string, any>>(this.#options, `${this.#repo(remote)}/pulls?state=${state}&sort=updated&direction=desc&per_page=100`, limit);
    return items.map((p) => ({
      number: Number(p['number']),
      title: text(p['title']),
      author: text(p['user']?.login),
      state: p['merged_at'] ? 'merged' : p['state'] === 'open' ? 'open' : 'closed',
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
      // 422: el nombre ya existe (u otro error de validación: si no existe, se informa el original).
      if (!(error instanceof ApiError) || error.status !== 422) throw error;
      const existing = await rest<Repo>(this.#options, 'GET', `/repos/${encode(owner)}/${encode(request.name)}`).catch(() => {
        throw error;
      });
      return { remote: existing.clone_url, created: false };
    }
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
