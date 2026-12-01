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
        if (route === 'GET /gl/user') return reply(200, { username: 'yo' });
        if (route === 'POST /gl/projects') return reply(201, { http_url_to_repo: `https://gitlab.com/yo/${body.path}.git` });
        reply(404, { message: `no esperado: ${route}` });
      });
    });
    await new Promise<void>((resolve) => platforms.listen(0, '127.0.0.1', resolve));
    const api = `http://127.0.0.1:${(platforms.address() as AddressInfo).port}`;

    const config = loadConfig({ MINIGIT_PORT: '4000', MINIGIT_DATA_DIR: 'data' }, tmp);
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

  it('crea los repositorios y registra el espejo', async () => {
    const r = await call('POST', '/api/mirrors', { name: 'web', create: { private: true, platforms: [{ platform: 'github' }, { platform: 'gitlab' }] } });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    assert.deepEqual(r.data.mirror.targets.map((t: { remote: string }) => t.remote), ['https://github.com/yo/web.git', 'https://gitlab.com/yo/web.git']);

  });

  it('el cuerpo mal formado se rechaza con un mensaje claro', async () => {
    assert.equal((await call('POST', '/api/mirrors', { name: 'x', create: 'si' })).status, 400);
    assert.equal((await call('POST', '/api/mirrors', { name: 'x', create: { private: 'si', platforms: [] } })).status, 400);
    assert.equal((await call('POST', '/api/mirrors', { name: 'x', create: { private: true, platforms: [{ platform: 'github', owner: 3 }] } })).status, 400);
  });
});
