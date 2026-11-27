import { accountEnv, accountId, accountLabel, accountsIn } from './accounts.ts';
import { hostOf, TokenConnector } from './platform-connector.ts';
import { GitlabApi } from './api/gitlab-api.ts';
import { gitlabWebhooks } from './webhooks.ts';

// GitLab (gitlab.com o una instancia propia con GITLAB_URL): token con el permiso write_repository.
export function gitlabConnector(env: NodeJS.ProcessEnv, account: string | null = null): TokenConnector {
  const v = accountEnv(env, 'GITLAB', account);
  const host = hostOf(v('URL'), 'gitlab.com');
  return new TokenConnector({
    id: accountId('gitlab', account),
    label: accountLabel('GitLab', account),
    urlExample: `https://${host}/usuario/proyecto.git`,
    hosts: [host],
    user: 'oauth2',
    token: v('TOKEN'),
    webhooks: gitlabWebhooks,
    api: (token) => new GitlabApi({ base: v('API_URL')?.trim() || `https://${host}/api/v4`, token }),
  });
}

// La cuenta principal y las extra (GITLAB_TOKEN_<NOMBRE> o GITLAB_URL_<NOMBRE>).
export function gitlabConnectors(env: NodeJS.ProcessEnv): TokenConnector[] {
  return accountsIn(env, 'GITLAB', ['TOKEN', 'URL']).map((account) => gitlabConnector(env, account));
}
