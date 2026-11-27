import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { builtInConnectors, ConnectorRegistry } from '../../src/infrastructure/out/connectors/connector-registry.ts';

const env = {
  GITHUB_TOKEN: 'gh-secreto',
  GITLAB_TOKEN: 'gl-secreto',
  GITLAB_URL: 'https://git.empresa.example',
  FORGEJO_USER: 'sergio',
  FORGEJO_TOKEN: 'fj-secreto',
};
const registry = new ConnectorRegistry(builtInConnectors(env));

describe('conectores incluidos', () => {
  it('cada uno solo acepta remotos de su propio host', () => {
    const cases: [string, string, boolean][] = [
      ['github', 'https://github.com/u/r.git', true],
      ['github', 'git@github.com:u/r.git', true],
      ['github', 'ssh://git@github.com/u/r.git', true],
      ['github', 'https://github.com.evil.example/u/r.git', false],
      ['github', 'https://evil.example/github.com/u/r.git', false],
      ['github', 'http://github.com/u/r.git', false],
      ['github', 'https://github.com/solo-usuario', false],
      ['github', 'https://github.com/u/../../r.git', false],
      ['github', 'https://usuario@github.com/u/r.git', false],
      ['github', 'C:/repos/secreto', false],
      ['github', '/srv/repos/otro.git', false],
      ['github', 'file:///srv/repos/otro.git', false],
      ['github', 'ext::sh -c touch% /tmp/x', false],
      ['github', 'ssh://-oProxyCommand=calc@github.com/u/r.git', false],
      ['github', '-oProxyCommand=calc@github.com:u/r.git', false],
      ['github', 'git@github.com:-u/r.git', false],
      ['github', 'https://github.com/-u/r.git', false],
      ['github', 'ssh://%E0@github.com/u/r.git', false],
      ['github', 'ssh://deploy.bot@github.com/u/r.git', true],
      ['gitlab', 'https://git.empresa.example/grupo/subgrupo/r.git', true],
      ['gitlab', 'https://gitlab.com/u/r.git', false],
      ['forgejo', 'https://codeberg.org/u/r.git', true],
      ['desconocido', 'https://github.com/u/r.git', false],
    ];
    for (const [platform, remote, expected] of cases) {
      assert.equal(registry.accepts(platform, remote), expected, `${platform} ${remote}`);
    }
  });

  it('el token solo se envía por HTTPS al host de su plataforma', () => {
    const header = registry.authHeader('github', 'https://github.com/u/r.git');
    assert.equal(header, `Basic ${Buffer.from('x-access-token:gh-secreto').toString('base64')}`);
    assert.equal(registry.authHeader('github', 'https://gitlab.com/u/r.git'), null);
    assert.equal(registry.authHeader('github', 'git@github.com:u/r.git'), null);
    assert.equal(registry.authHeader('gitlab', 'https://gitlab.com/u/r.git'), null);
    assert.ok(registry.authHeader('gitlab', 'https://git.empresa.example/u/r.git'));
    assert.ok(registry.authHeader('forgejo', 'https://codeberg.org/u/r.git')?.startsWith('Basic '));
  });

  it('dice qué conectores tienen credenciales y cuáles son secretas', () => {
    const none = new ConnectorRegistry(builtInConnectors({ FORGEJO_TOKEN: 'x' }));
    assert.deepEqual(none.list().map((c) => c.configured), [false, false, false]);
    assert.deepEqual([...registry.secrets()].sort(), ['fj-secreto', 'gh-secreto', 'gl-secreto']);
  });
});
