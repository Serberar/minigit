import { TokenConnector } from './platform-connector.ts';
import { GithubApi } from './api/github-api.ts';
import { githubWebhooks } from './webhooks.ts';

// GitHub: token de acceso con permiso de escritura en el contenido de los repositorios.
export function githubConnector(env: NodeJS.ProcessEnv): TokenConnector {
  return new TokenConnector({
    id: 'github',
    label: 'GitHub',
    urlExample: 'https://github.com/usuario/proyecto.git',
    hosts: ['github.com'],
    user: 'x-access-token',
    token: env['GITHUB_TOKEN'],
    webhooks: githubWebhooks,
    api: (token) => new GithubApi({ base: env['GITHUB_API_URL']?.trim() || 'https://api.github.com', token }),
  });
}
