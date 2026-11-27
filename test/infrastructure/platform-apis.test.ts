import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, describe, it } from 'node:test';
import { ForgejoApi } from '../../src/infrastructure/out/connectors/api/forgejo-api.ts';
import { GithubApi } from '../../src/infrastructure/out/connectors/api/github-api.ts';
import { GitlabApi } from '../../src/infrastructure/out/connectors/api/gitlab-api.ts';

// Servidor que imita la API de una plataforma: responde lo programado y apunta cada petición.
interface Seen {
  method: string;
  path: string;
  headers: IncomingMessage['headers'];
  body: any;
}
type Reply = [number, unknown] | ((seen: Seen) => [number, unknown]);

describe('clientes de las API de las plataformas', () => {
  let server: Server;
  let base: string;
  const seen: Seen[] = [];
  let routes: Record<string, Reply> = {};

  before(async () => {
    server = createServer((req, res) => {
      let text = '';
      req.on('data', (c) => (text += c));
      req.on('end', () => {
        const entry: Seen = { method: req.method ?? '', path: req.url ?? '', headers: req.headers, body: text ? JSON.parse(text) : null };
        seen.push(entry);
        const route = routes[`${entry.method} ${entry.path}`];
        const [status, body] = typeof route === 'function' ? route(entry) : (route ?? [404, { message: 'Not Found' }]);
        if (status === 302) {
          res.writeHead(302, { Location: 'http://atacante.example/' });
          res.end();
          return;
        }
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(body));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  after(() => new Promise((resolve) => server.close(resolve)));

  beforeEach(() => {
    seen.length = 0;
    routes = {};
  });

  const repo = { owner: null, name: 'nuevo', private: true, description: 'Mi proyecto' };
  const hook = { remote: 'https://github.com/yo/nuevo.git', url: 'https://minigit.example/webhooks/nuevo/github', secret: 's3cr3t' };

  describe('GitHub', () => {
    const api = () => new GithubApi({ base, token: 'gh-token' });

    it('crea el repositorio en la cuenta del token, con las cabeceras de la API', async () => {
      routes = { 'GET /user': [200, { login: 'yo' }], 'POST /user/repos': [201, { clone_url: 'https://github.com/yo/nuevo.git' }] };
      assert.deepEqual(await api().createRepository(repo), { remote: 'https://github.com/yo/nuevo.git', created: true });
      const post = seen[1]!;
      assert.equal(post.headers.authorization, 'Bearer gh-token');
      assert.equal(post.headers['x-github-api-version'], '2026-03-10');
      assert.equal(post.headers.accept, 'application/vnd.github+json');
      assert.deepEqual(post.body, { name: 'nuevo', private: true, description: 'Mi proyecto', auto_init: false });
    });

    it('en una organización, y si ya existe lo reutiliza', async () => {
      routes = {
        'GET /user': [200, { login: 'yo' }],
        'POST /orgs/mi-org/repos': [422, { message: 'Repository creation failed.', errors: [{ message: 'name already exists on this account' }] }],
        'GET /repos/mi-org/nuevo': [200, { clone_url: 'https://github.com/mi-org/nuevo.git' }],
      };
      assert.deepEqual(await api().createRepository({ ...repo, owner: 'mi-org' }), { remote: 'https://github.com/mi-org/nuevo.git', created: false });
    });

    it('un 422 que no es "ya existe" se informa tal cual', async () => {
      routes = { 'GET /user': [200, { login: 'yo' }], 'POST /user/repos': [422, { message: 'nombre no válido' }] };
      await assert.rejects(api().createRepository(repo), /GitHub respondió 422: "nombre no válido"/);
    });

    it('crea el webhook de push con su secreto, o actualiza el existente sin perderlo', async () => {
      routes = { 'GET /repos/yo/nuevo/hooks?per_page=100': [200, []], 'POST /repos/yo/nuevo/hooks': [201, { id: 1 }] };
      assert.equal(await api().ensureWebhook(hook), 'created');
      assert.deepEqual(seen[1]!.body, {
        name: 'web',
        active: true,
        events: ['push'],
        config: { url: hook.url, content_type: 'json', secret: 's3cr3t', insecure_ssl: '0' },
      });

      seen.length = 0;
      routes = {
        'GET /repos/yo/nuevo/hooks?per_page=100': [200, [{ id: 7, config: { url: hook.url } }]],
        'PATCH /repos/yo/nuevo/hooks/7': [200, { id: 7 }],
      };
      assert.equal(await api().ensureWebhook(hook), 'updated');
      assert.equal(seen[1]!.body.config.secret, 's3cr3t');
    });

    it('los errores no muestran el token y no se siguen redirecciones', async () => {
      routes = { 'GET /user': [401, { message: 'Bad credentials for gh-token' }] };
      await assert.rejects(api().createRepository(repo), (e: Error) => /GitHub respondió 401/.test(e.message) && !e.message.includes('gh-token'));
      routes = { 'GET /user': [302, null] };
      await assert.rejects(api().createRepository(repo), /GitHub no responde/);
      assert.equal(seen.length, 2, 'no fue al sitio de la redirección');
    });
  });

  describe('GitLab', () => {
    const api = () => new GitlabApi({ base, token: 'gl-token' });

    it('crea el proyecto (en un grupo, si se pide) con PRIVATE-TOKEN', async () => {
      routes = {
        'GET /user': [200, { username: 'yo' }],
        'GET /namespaces/mi-grupo%2Fsub': [200, { id: 5 }],
        'POST /projects': [201, { http_url_to_repo: 'https://gitlab.com/mi-grupo/sub/nuevo.git' }],
      };
      const created = await api().createRepository({ ...repo, owner: 'mi-grupo/sub' });
      assert.deepEqual(created, { remote: 'https://gitlab.com/mi-grupo/sub/nuevo.git', created: true });
      const post = seen.find((s) => s.method === 'POST')!;
      assert.equal(post.headers['private-token'], 'gl-token');
      assert.deepEqual(post.body, { name: 'nuevo', path: 'nuevo', description: 'Mi proyecto', visibility: 'private', namespace_id: 5 });
    });

    it('si el proyecto ya existe, lo reutiliza', async () => {
      routes = {
        'GET /user': [200, { username: 'yo' }],
        'POST /projects': [400, { message: { name: ['has already been taken'] } }],
        'GET /projects/yo%2Fnuevo': [200, { http_url_to_repo: 'https://gitlab.com/yo/nuevo.git' }],
      };
      assert.deepEqual(await api().createRepository(repo), { remote: 'https://gitlab.com/yo/nuevo.git', created: false });
    });

    it('webhook con el secreto como token, también en subgrupos', async () => {
      const remote = 'https://gitlab.com/g/sub/nuevo.git';
      routes = { 'GET /projects/g%2Fsub%2Fnuevo/hooks?per_page=100': [200, []], 'POST /projects/g%2Fsub%2Fnuevo/hooks': [201, { id: 1 }] };
      assert.equal(await api().ensureWebhook({ ...hook, remote }), 'created');
      assert.deepEqual(seen[1]!.body, { url: hook.url, token: 's3cr3t', push_events: true, tag_push_events: true, enable_ssl_verification: true });
      seen.length = 0;
      routes = {
        'GET /projects/g%2Fsub%2Fnuevo/hooks?per_page=100': [200, [{ id: 9, url: hook.url }]],
        'PUT /projects/g%2Fsub%2Fnuevo/hooks/9': [200, { id: 9 }],
      };
      assert.equal(await api().ensureWebhook({ ...hook, remote }), 'updated');
    });
  });

  describe('Forgejo', () => {
    const api = () => new ForgejoApi({ base, token: 'fj-token' });

    it('crea el repositorio con "Authorization: token", y si ya existe (409) lo reutiliza', async () => {
      routes = { 'GET /user': [200, { login: 'yo' }], 'POST /user/repos': [201, { clone_url: 'https://codeberg.org/yo/nuevo.git' }] };
      assert.deepEqual(await api().createRepository(repo), { remote: 'https://codeberg.org/yo/nuevo.git', created: true });
      assert.equal(seen[1]!.headers.authorization, 'token fj-token');
      seen.length = 0;
      routes = {
        'GET /user': [200, { login: 'yo' }],
        'POST /orgs/equipo/repos': [409, { message: 'The repository with the same name already exists.' }],
        'GET /repos/equipo/nuevo': [200, { clone_url: 'https://codeberg.org/equipo/nuevo.git' }],
      };
      assert.deepEqual(await api().createRepository({ ...repo, owner: 'equipo' }), { remote: 'https://codeberg.org/equipo/nuevo.git', created: false });
    });

    it('webhook de tipo forgejo con su secreto, o actualiza el existente', async () => {
      const remote = 'https://codeberg.org/yo/nuevo.git';
      routes = { 'GET /repos/yo/nuevo/hooks': [200, []], 'POST /repos/yo/nuevo/hooks': [201, { id: 1 }] };
      assert.equal(await api().ensureWebhook({ ...hook, remote }), 'created');
      assert.deepEqual(seen[1]!.body, { type: 'forgejo', active: true, events: ['push'], config: { url: hook.url, content_type: 'json', secret: 's3cr3t' } });
      seen.length = 0;
      routes = { 'GET /repos/yo/nuevo/hooks': [200, [{ id: 3, config: { url: hook.url } }]], 'PATCH /repos/yo/nuevo/hooks/3': [200, { id: 3 }] };
      assert.equal(await api().ensureWebhook({ ...hook, remote }), 'updated');
    });
  });
});
