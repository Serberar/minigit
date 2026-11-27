import { hostOf, TokenConnector } from './platform-connector.ts';
import { ForgejoApi } from './api/forgejo-api.ts';
import { forgejoWebhooks } from './webhooks.ts';

// Forgejo (Codeberg por defecto, o una instancia propia con FORGEJO_URL).
// Se autentica con el usuario y un token de acceso con permiso de escritura en repositorios.
export function forgejoConnector(env: NodeJS.ProcessEnv): TokenConnector {
  const host = hostOf(env['FORGEJO_URL'], 'codeberg.org');
  return new TokenConnector({
    id: 'forgejo',
    label: 'Forgejo',
    urlExample: `https://${host}/usuario/proyecto.git`,
    hosts: [host],
    user: env['FORGEJO_USER'],
    token: env['FORGEJO_TOKEN'],
    webhooks: forgejoWebhooks,
    api: (token) => new ForgejoApi({ base: env['FORGEJO_API_URL']?.trim() || `https://${host}/api/v1`, token }),
  });
}
