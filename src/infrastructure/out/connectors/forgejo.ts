import { accountEnv, accountId, accountLabel, accountsIn } from './accounts.ts';
import { hostOf, TokenConnector } from './platform-connector.ts';
import { ForgejoApi } from './api/forgejo-api.ts';
import { forgejoWebhooks } from './webhooks.ts';

// Forgejo (Codeberg por defecto, o una instancia propia con FORGEJO_URL).
// Se autentica con el usuario y un token de acceso con permiso de escritura en repositorios.
export function forgejoConnector(env: NodeJS.ProcessEnv, account: string | null = null): TokenConnector {
  const v = accountEnv(env, 'FORGEJO', account);
  const host = hostOf(v('URL'), 'codeberg.org');
  return new TokenConnector({
    id: accountId('forgejo', account),
    label: accountLabel('Forgejo', account),
    urlExample: `https://${host}/usuario/proyecto.git`,
    hosts: [host],
    user: v('USER'),
    token: v('TOKEN'),
    webhooks: forgejoWebhooks,
    api: (token) => new ForgejoApi({ base: v('API_URL')?.trim() || `https://${host}/api/v1`, token }),
  });
}

// La cuenta principal y las extra (FORGEJO_TOKEN_<NOMBRE>, FORGEJO_URL_<NOMBRE> o FORGEJO_USER_<NOMBRE>).
export function forgejoConnectors(env: NodeJS.ProcessEnv): TokenConnector[] {
  return accountsIn(env, 'FORGEJO', ['TOKEN', 'URL', 'USER']).map((account) => forgejoConnector(env, account));
}
