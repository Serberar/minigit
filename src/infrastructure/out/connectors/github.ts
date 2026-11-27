import { TokenConnector } from './platform-connector.ts';

// GitHub: token de acceso con permiso de escritura en el contenido de los repositorios.
export function githubConnector(env: NodeJS.ProcessEnv): TokenConnector {
  return new TokenConnector({
    id: 'github',
    label: 'GitHub',
    urlExample: 'https://github.com/usuario/proyecto.git',
    hosts: ['github.com'],
    user: 'x-access-token',
    token: env['GITHUB_TOKEN'],
  });
}
