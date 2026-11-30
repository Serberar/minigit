import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createMinigit, WEB_DIR } from '../../src/bootstrap.ts';
import { loadConfig } from '../../src/infrastructure/config/config.ts';
import { loadSecrets, type Secrets } from '../../src/infrastructure/config/secrets.ts';
import { LocalConnector } from '../support/local-connector.ts';

// La interfaz web: cómo se sirve y que esté completa. Que funcione en un navegador lo comprueba
// scripts/ui-check.ts con Chrome o Edge de verdad.
describe('interfaz web', () => {
  let tmp: string;
  let server: Server;
  let close: () => void;
  let base: string;
  let secrets: Secrets;

  before(async () => {
    tmp = await mkdtemp(path.join(tmpdir(), 'minigit web '));
    const config = loadConfig({ MINIGIT_DATA_DIR: 'datos' }, tmp);
    secrets = await loadSecrets(config);
    ({ server, close } = createMinigit({ config, secrets, connectors: [new LocalConnector('uno', 'Uno'), new LocalConnector('dos', 'Dos')] }));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  after(async () => {
    await new Promise((resolve) => server.close(resolve));
    close();
    await rm(tmp, { recursive: true, force: true });
  });

  it('sirve la página, los estilos, el icono y los módulos con su tipo y sin caché', async () => {
    for (const [p, type] of [
      ['/', 'text/html'],
      ['/styles.css', 'text/css'],
      ['/favicon.svg', 'image/svg+xml'],
      ['/js/main.js', 'text/javascript'],
      ['/js/views/mirror.js', 'text/javascript'],
    ] as const) {
      const res = await fetch(base + p);
      assert.equal(res.status, 200, p);
      assert.match(res.headers.get('content-type') ?? '', new RegExp(type.replace('+', '\\+')), p);
      // Sin caché: tras actualizar Minigit, la interfaz nueva llega a la primera.
      assert.equal(res.headers.get('cache-control'), 'no-store', p);
      assert.match(res.headers.get('content-security-policy') ?? '', /script-src 'self'/, p);
    }
  });

  it('todos los módulos que importa la interfaz existen y se sirven', async () => {
    const seen = new Set<string>();
    const visit = async (url: string): Promise<void> => {
      if (seen.has(url)) return;
      seen.add(url);
      const res = await fetch(base + url);
      assert.equal(res.status, 200, `${url} no se sirve`);
      const code = await res.text();
      for (const m of code.matchAll(/(?:import|export)\s[^'";]*?from\s*['"](\.{1,2}\/[^'"]+)['"]/g)) {
        await visit(new URL(m[1]!, `http://x${url}`).pathname);
      }
    };
    const html = await (await fetch(base + '/')).text();
    const entry = /<script type="module" src="([^"]+)"/.exec(html)?.[1];
    assert.equal(entry, '/js/main.js');
    await visit(entry!);
    const onDisk = (dir: string): string[] =>
      readdirSync(path.join(WEB_DIR, dir), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? onDisk(`${dir}/${e.name}`) : [`/${dir}/${e.name}`]));
    assert.deepEqual([...seen].sort(), onDisk('js').sort(), 'no sobra ningún módulo sin usar');
  });

  it('no sirve nada fuera de la interfaz', async () => {
    for (const p of ['/js/../src/main.ts', '/js/main.ts', '/js/a/b/c.js', '/js/Main.js', '/js/%2e%2e/core.js', '/js/', '/js/nada.js', '/app.js', '/package.json']) {
      assert.equal((await fetch(base + p)).status, 404, p);
    }
  });

  it('/api/info dice la versión y si Minigit se ejecuta en este equipo, solo con sesión', async () => {
    assert.equal((await fetch(`${base}/api/info`)).status, 401);
    const info = (await (await fetch(`${base}/api/info`, { headers: { Authorization: `Bearer ${secrets.apiToken}` } })).json()) as Record<string, unknown>;
    const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { version: string };
    assert.deepEqual(info, { version: pkg.version, local: true, publicUrl: null, storage: 'sqlite', desktop: false });
  });

  it('/api/settings da los detalles de la instalación sin ningún secreto; /api/reconcile pone al día', async () => {
    const auth = { headers: { Authorization: `Bearer ${secrets.apiToken}` } };
    assert.equal((await fetch(`${base}/api/settings`)).status, 401);
    const res = await fetch(`${base}/api/settings`, auth);
    const text = await res.text();
    const s = JSON.parse(text) as Record<string, any>;
    assert.equal(s['storage'], 'sqlite');
    assert.equal(s['diskHealthy'], true);
    assert.match(String(s['git']), /^\d+\.\d+/);
    assert.deepEqual(s['token'], { source: 'file', file: secrets.apiTokenFile });
    assert.deepEqual([s['reconcile'].everySeconds, s['reconcile'].pollMinutes, s['reconcile'].last], [60, 10, null]);
    for (const secret of [secrets.apiToken, secrets.hookToken]) assert.ok(!text.includes(secret), 'sin tokens');
    const run = (await (await fetch(`${base}/api/reconcile`, { method: 'POST', ...auth, headers: { ...auth.headers, Origin: base } })).json()) as Record<string, unknown>;
    assert.equal(run['pollPlatforms'], true);
    assert.equal((await (await fetch(`${base}/api/settings`, auth)).json() as any).reconcile.last.at, run['at']);
  });

  it('la interfaz no nombra ninguna plataforma concreta: los nombres llegan de los conectores', () => {
    const files = ['index.html', ...readdirSync(path.join(WEB_DIR, 'js'), { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.js')).map((f) => `js/${f}`)];
    for (const f of files) assert.doesNotMatch(readFileSync(path.join(WEB_DIR, f), 'utf8'), /github|gitlab|forgejo|codeberg/i, f);
  });
});
