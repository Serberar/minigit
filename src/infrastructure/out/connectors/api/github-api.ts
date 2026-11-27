import type { CreatedRepository, RepositoryRequest, WebhookRequest } from '../../../../application/ports/out/platform-api.ts';
import { ApiError, encode, repositoryPath, rest, type PlatformApiClient, type RestOptions } from './rest.ts';

interface Repo {
  clone_url: string;
}
interface Hook {
  id: number;
  config?: { url?: string };
}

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

  async ensureWebhook(request: WebhookRequest): Promise<'created' | 'updated'> {
    const repo = repositoryPath(request.remote).split('/').map(encode).join('/');
    const hooks = await rest<Hook[]>(this.#options, 'GET', `/repos/${repo}/hooks?per_page=100`);
    // Al actualizar hay que volver a mandar el secreto: si no, GitHub lo borra.
    const config = { url: request.url, content_type: 'json', secret: request.secret, insecure_ssl: '0' };
    const existing = hooks.find((h) => h.config?.url === request.url);
    if (existing) {
      await rest(this.#options, 'PATCH', `/repos/${repo}/hooks/${existing.id}`, { active: true, events: ['push'], config });
      return 'updated';
    }
    await rest(this.#options, 'POST', `/repos/${repo}/hooks`, { name: 'web', active: true, events: ['push'], config });
    return 'created';
  }

  async removeWebhook(request: { remote: string; url: string }): Promise<'removed' | 'absent'> {
    const repo = repositoryPath(request.remote).split('/').map(encode).join('/');
    const hooks = await rest<Hook[]>(this.#options, 'GET', `/repos/${repo}/hooks?per_page=100`);
    const existing = hooks.filter((h) => h.config?.url === request.url);
    for (const h of existing) await rest(this.#options, 'DELETE', `/repos/${repo}/hooks/${h.id}`);
    return existing.length ? 'removed' : 'absent';
  }
}
