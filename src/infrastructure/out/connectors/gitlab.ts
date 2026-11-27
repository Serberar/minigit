import { hostOf, TokenConnector } from './platform-connector.ts';
import { GitlabApi } from './api/gitlab-api.ts';
import { gitlabWebhooks } from './webhooks.ts';

// GitLab (gitlab.com o una instancia propia con GITLAB_URL): token con el permiso write_repository.
export function gitlabConnector(env: NodeJS.ProcessEnv): TokenConnector {
  const host = hostOf(env['GITLAB_URL'], 'gitlab.com');
  return new TokenConnector({
    id: 'gitlab',
    label: 'GitLab',
    urlExample: `https://${host}/usuario/proyecto.git`,
    hosts: [host],
    user: 'oauth2',
    token: env['GITLAB_TOKEN'],
    webhooks: gitlabWebhooks,
    api: (token) => new GitlabApi({ base: env['GITLAB_API_URL']?.trim() || `https://${host}/api/v4`, token }),
  });
}
