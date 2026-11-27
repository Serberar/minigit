import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { builtInConnectors, ConnectorRegistry } from '../../src/infrastructure/out/connectors/connector-registry.ts';
import { hmacHex } from '../../src/infrastructure/out/connectors/webhooks.ts';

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

describe('avisos (webhooks) de cada plataforma', () => {
  const secret = 'secreto-compartido';
  const push = JSON.stringify({ ref: 'refs/heads/main', before: 'a'.repeat(40), after: 'b'.repeat(40) });
  const sign = (body: string) => hmacHex(secret, body);
  const parse = (platform: string, headers: Record<string, string>, body = push) =>
    registry.parseWebhook(platform, { headers, body, secret });

  it('GitHub: firma HMAC en X-Hub-Signature-256', () => {
    assert.deepEqual(parse('github', { 'x-github-event': 'push', 'x-hub-signature-256': `sha256=${sign(push)}` }), {
      kind: 'branch',
      branch: 'main',
      commit: 'b'.repeat(40),
    });
    assert.deepEqual(parse('github', { 'x-github-event': 'push', 'x-hub-signature-256': `sha256=${'0'.repeat(64)}` }), { kind: 'unauthorized' });
    assert.deepEqual(parse('github', { 'x-github-event': 'push' }), { kind: 'unauthorized' });
    const ping = '{"zen":"x"}';
    assert.deepEqual(parse('github', { 'x-github-event': 'ping', 'x-hub-signature-256': `sha256=${sign(ping)}` }, ping), { kind: 'ping' });
    assert.equal(parse('github', { 'x-github-event': 'issues', 'x-hub-signature-256': `sha256=${sign(push)}` }).kind, 'ignored');
    const form = `payload=${encodeURIComponent(push)}`;
    assert.equal(parse('github', { 'x-github-event': 'push', 'x-hub-signature-256': `sha256=${sign(form)}` }, form).kind, 'branch');
    const deleted = JSON.stringify({ ref: 'refs/heads/vieja', after: '0'.repeat(40), deleted: true });
    assert.deepEqual(parse('github', { 'x-github-event': 'push', 'x-hub-signature-256': `sha256=${sign(deleted)}` }, deleted), {
      kind: 'branch',
      branch: 'vieja',
      commit: null,
    });
    const tag = JSON.stringify({ ref: 'refs/tags/v1', after: 'c'.repeat(40) });
    assert.deepEqual(parse('github', { 'x-github-event': 'push', 'x-hub-signature-256': `sha256=${sign(tag)}` }, tag), { kind: 'tag' });
  });

  it('GitLab: secreto tal cual en X-Gitlab-Token', () => {
    assert.equal(parse('gitlab', { 'x-gitlab-event': 'Push Hook', 'x-gitlab-token': secret }).kind, 'branch');
    assert.equal(parse('gitlab', { 'x-gitlab-event': 'Tag Push Hook', 'x-gitlab-token': secret }).kind, 'branch');
    assert.deepEqual(parse('gitlab', { 'x-gitlab-event': 'Push Hook', 'x-gitlab-token': 'otro' }), { kind: 'unauthorized' });
    assert.equal(parse('gitlab', { 'x-gitlab-event': 'Issue Hook', 'x-gitlab-token': secret }).kind, 'ignored');
  });

  it('Forgejo (y Gitea): firma HMAC en hexadecimal', () => {
    assert.equal(parse('forgejo', { 'x-forgejo-event': 'push', 'x-forgejo-signature': sign(push) }).kind, 'branch');
    assert.equal(parse('forgejo', { 'x-gitea-event': 'push', 'x-gitea-signature': sign(push) }).kind, 'branch');
    assert.deepEqual(parse('forgejo', { 'x-forgejo-event': 'push', 'x-forgejo-signature': sign('otro cuerpo') }), { kind: 'unauthorized' });
  });

  it('una plataforma sin conector no se acepta', () => {
    assert.deepEqual(parse('desconocida', {}), { kind: 'unauthorized' });
  });
});

// Varias cuentas de una misma plataforma: GITHUB_TOKEN_<NOMBRE>, GITLAB_URL_<NOMBRE>...
describe('varias cuentas por plataforma', () => {
  const multi = new ConnectorRegistry(
    builtInConnectors({
      GITHUB_TOKEN: 'gh-personal',
      GITHUB_TOKEN_TRABAJO: 'gh-trabajo',
      GITHUB_TOKEN_EMPRESA: 'ghe-empresa',
      GITHUB_URL_EMPRESA: 'https://github.empresa.example',
      GITLAB_URL_INTERNO: 'https://gitlab.interno.example',
      FORGEJO_USER_CASA: 'yo',
      FORGEJO_TOKEN_CASA: 'fj-casa',
      FORGEJO_URL_CASA: 'https://forgejo.casa.example',
      GITHUB_TOKEN_mal: 'ignorado',
      GITHUB_TOKEN_CON_GUION: 'ignorado',
      GITHUB_TOKEN_VACIO: '  ',
    }),
  );
  const ids = multi.list().map((c) => c.id);

  it('cada cuenta es un conector con su identificador y su nombre', () => {
    assert.deepEqual(ids, ['github', 'github-empresa', 'github-trabajo', 'gitlab', 'gitlab-interno', 'forgejo', 'forgejo-casa']);
    assert.equal(multi.list().find((c) => c.id === 'github-trabajo')?.label, 'GitHub (trabajo)');
    assert.equal(multi.list().find((c) => c.id === 'gitlab-interno')?.configured, false, 'sin token: solo remotos públicos');
  });

  it('cada cuenta usa su propio token y solo con su host', () => {
    const basic = (user: string, token: string) => `Basic ${Buffer.from(`${user}:${token}`).toString('base64')}`;
    assert.equal(multi.authHeader('github', 'https://github.com/u/r.git'), basic('x-access-token', 'gh-personal'));
    assert.equal(multi.authHeader('github-trabajo', 'https://github.com/u/r.git'), basic('x-access-token', 'gh-trabajo'));
    assert.equal(multi.authHeader('github-empresa', 'https://github.empresa.example/u/r.git'), basic('x-access-token', 'ghe-empresa'));
    assert.equal(multi.authHeader('github-empresa', 'https://github.com/u/r.git'), null, 'el token de la empresa no va a github.com');
    assert.equal(multi.accepts('github-empresa', 'https://github.com/u/r.git'), false);
    assert.equal(multi.accepts('gitlab-interno', 'https://gitlab.interno.example/g/r.git'), true);
    assert.equal(multi.authHeader('forgejo-casa', 'https://forgejo.casa.example/u/r.git'), basic('yo', 'fj-casa'));
    assert.deepEqual([...multi.secrets()].sort(), ['fj-casa', 'gh-personal', 'gh-trabajo', 'ghe-empresa']);
  });

  it('cada cuenta usa la API de su instancia', () => {
    assert.equal(multi.canAutomate('github-trabajo'), true);
    assert.equal(multi.canAutomate('gitlab-interno'), false);
  });
});
