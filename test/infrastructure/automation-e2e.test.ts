import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createMinigit } from '../../src/bootstrap.ts';
import { loadConfig } from '../../src/infrastructure/config/config.ts';
import { loadSecrets, type Secrets } from '../../src/infrastructure/config/secrets.ts';
import { builtInConnectors } from '../../src/infrastructure/out/connectors/connector-registry.ts';

// Alta automática de punta a punta: Minigit real con los conectores de producción, y las API de GitHub y
// GitLab imitadas por un servidor local (GITHUB_API_URL, GITLAB_API_URL).
describe('alta automática de un espejo', () => {
  let tmp: string;
  let platforms: Server;
  let minigit: Server;
  let base: string;
  let secrets: Secrets;
  const hooks: { platform: string; url: string; secret: string }[] = [];
  const updates: string[] = [];

  before(async () => {
    tmp = await mkdtemp(path.join(tmpdir(), 'minigit alta '));
    platforms = createServer((req, res) => {
      let text = '';
      req.on('data', (c) => (text += c));
      req.on('end', () => {
        const body = text ? JSON.parse(text) : null;
        const route = `${req.method} ${req.url}`;
        const reply = (status: number, data: unknown) => {
          res.writeHead(status, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(data));
        };
        if (route === 'GET /gh/user') return reply(200, { login: 'yo' });
        if (route === 'POST /gh/user/repos') return reply(201, { clone_url: `https://github.com/yo/${body.name}.git` });
        if (route === 'GET /gh/repos/yo/web/hooks?per_page=100') {
          return reply(200, hooks.filter((h) => h.platform === 'github').map((h, i) => ({ id: i + 1, config: { url: h.url } })));
        }
        if (route === 'PATCH /gh/repos/yo/web/hooks/1') {
          updates.push(`github:${body.config.secret}`);
          return reply(200, { id: 1 });
        }
        if (route === 'POST /gh/repos/yo/web/hooks') {
          hooks.push({ platform: 'github', url: body.config.url, secret: body.config.secret });
          return reply(201, { id: 1 });
        }
        if (route === 'GET /gl/user') return reply(200, { username: 'yo' });
        if (route === 'POST /gl/projects') return reply(201, { http_url_to_repo: `https://gitlab.com/yo/${body.path}.git` });
        if (route === 'GET /gl/projects/yo%2Fweb/hooks?per_page=100') {
          return reply(200, hooks.filter((h) => h.platform === 'gitlab').map((h, i) => ({ id: i + 1, url: h.url })));
        }
        if (route === 'PUT /gl/projects/yo%2Fweb/hooks/1') {
          updates.push(`gitlab:${body.token}`);
          return reply(200, { id: 1 });
        }
        if (route === 'POST /gl/projects/yo%2Fweb/hooks') {
          hooks.push({ platform: 'gitlab', url: body.url, secret: body.token });
          return reply(201, { id: 1 });
        }
        reply(404, { message: `no esperado: ${route}` });
      });
    });
    await new Promise<void>((resolve) => platforms.listen(0, '127.0.0.1', resolve));
    const api = `http://127.0.0.1:${(platforms.address() as AddressInfo).port}`;

    const config = loadConfig({ MINIGIT_PORT: '4000', MINIGIT_DATA_DIR: 'data', MINIGIT_PUBLIC_URL: 'https://minigit.example' }, tmp);
    secrets = await loadSecrets(config);
    const env = { GITHUB_TOKEN: 'gh', GITHUB_API_URL: `${api}/gh`, GITLAB_TOKEN: 'gl', GITLAB_API_URL: `${api}/gl` };
    ({ server: minigit } = createMinigit({ config, secrets, connectors: builtInConnectors(env) }));
    await new Promise<void>((resolve) => minigit.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(minigit.address() as AddressInfo).port}`;
  });

  after(async () => {
    await new Promise((resolve) => minigit.close(resolve));
    await new Promise((resolve) => platforms.close(resolve));
    await rm(tmp, { recursive: true, force: true });
  });

  const call = async (method: string, route: string, body?: unknown) => {
    const res = await fetch(`${base}${route}`, {
      method,
      headers: { Authorization: `Bearer ${secrets.apiToken}`, 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: res.status, data: (await res.json()) as any };
  };

  it('crea los repositorios, registra el espejo y configura los webhooks con sus secretos', async () => {
    const r = await call('POST', '/api/mirrors', { name: 'web', create: { private: true, platforms: [{ platform: 'github' }, { platform: 'gitlab' }] } });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    assert.deepEqual(r.data.mirror.targets.map((t: { remote: string }) => t.remote), ['https://github.com/yo/web.git', 'https://gitlab.com/yo/web.git']);
    assert.deepEqual(r.data.webhooks.map((w: { result: string }) => w.result), ['ok', 'ok']);

    const expected = (await call('GET', '/api/mirrors/web/webhooks')).data;
    const byPlatform = (list: { platform: string; url: string; secret: string }[]) =>
      list.map((h) => [h.platform, h.url, h.secret]).sort((a, b) => String(a[0]).localeCompare(String(b[0])));
    assert.deepEqual(byPlatform(hooks), byPlatform(expected));
    assert.ok(hooks.some((h) => h.url === 'https://minigit.example/webhooks/web/github'));
  });

  it('el cuerpo mal formado se rechaza con un mensaje claro', async () => {
    assert.equal((await call('POST', '/api/mirrors', { name: 'x', create: 'si' })).status, 400);
    assert.equal((await call('POST', '/api/mirrors', { name: 'x', create: { private: 'si', platforms: [] } })).status, 400);
    assert.equal((await call('POST', '/api/mirrors', { name: 'x', create: { private: true, platforms: [{ platform: 'github', owner: 3 }] } })).status, 400);
  });

  it('configura de nuevo los webhooks de un espejo (actualiza, no duplica)', async () => {
    const r = await call('POST', '/api/mirrors/web/webhooks');
    assert.equal(r.status, 200);
    assert.deepEqual(r.data.map((o: { detail: string }) => o.detail), ['Webhook actualizado.', 'Webhook actualizado.']);
    assert.equal(hooks.length, 2, 'no se duplican');
    // Las plataformas se actualizan en paralelo: el orden de llegada no importa.
    assert.deepEqual([...updates].sort(), hooks.map((h) => `${h.platform}:${h.secret}`).sort(), 'se actualizan con el mismo secreto');
  });
});
