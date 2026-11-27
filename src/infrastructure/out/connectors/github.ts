import { accountEnv, accountId, accountLabel, accountsIn } from './accounts.ts';
import { hostOf, TokenConnector } from './platform-connector.ts';
import { GithubApi } from './api/github-api.ts';
import { githubWebhooks } from './webhooks.ts';

// GitHub: token de acceso con permiso de escritura en el contenido de los repositorios. GITHUB_URL solo para
// GitHub Enterprise Server (su API está en /api/v3 salvo que se indique GITHUB_API_URL).
export function githubConnector(env: NodeJS.ProcessEnv, account: string | null = null): TokenConnector {
  const v = accountEnv(env, 'GITHUB', account);
  const host = hostOf(v('URL'), 'github.com');
  const defaultApi = host === 'github.com' ? 'https://api.github.com' : `https://${host}/api/v3`;
  return new TokenConnector({
    id: accountId('github', account),
    label: accountLabel('GitHub', account),
    urlExample: `https://${host}/usuario/proyecto.git`,
    hosts: [host],
    user: 'x-access-token',
    token: v('TOKEN'),
    webhooks: githubWebhooks,
    api: (token) => new GithubApi({ base: v('API_URL')?.trim() || defaultApi, token }),
  });
}

// La cuenta principal y las extra (GITHUB_TOKEN_<NOMBRE> o GITHUB_URL_<NOMBRE>).
export function githubConnectors(env: NodeJS.ProcessEnv): TokenConnector[] {
  return accountsIn(env, 'GITHUB', ['TOKEN', 'URL']).map((account) => githubConnector(env, account));
}
