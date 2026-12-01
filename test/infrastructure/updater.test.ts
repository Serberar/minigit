import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { isNewer, Updater } from '../../src/infrastructure/config/updater.ts';

// Actualizaciones con un GitHub simulado: nunca se sale a internet.
describe('actualizaciones de la app de escritorio', () => {
  let tmp: string;
  const exe = Buffer.from('MZ el Minigit.exe nuevo');
  const sha = createHash('sha256').update(exe).digest('hex');
  const release = (over: Record<string, unknown> = {}) => ({
    tag_name: 'v0.3.0',
    html_url: 'https://github.com/Serberar/minigit/releases/tag/v0.3.0',
    draft: false,
    prerelease: false,
    assets: [{ name: 'Minigit.exe', digest: `sha256:${sha}`, browser_download_url: 'https://github.com/Serberar/minigit/releases/download/v0.3.0/Minigit.exe' }],
    ...over,
  });
  // Un fetch que responde a la API de releases con `latest` y a la descarga con `body`.
  const fake = (latest: unknown, body: Buffer = exe, status = 200) =>
    (async (url: string | URL | Request) => {
      const u = String(url);
      if (u.includes('/releases/latest')) return latest === 404 ? new Response('{}', { status: 404 }) : new Response(JSON.stringify(latest), { status });
      return new Response(body, { status: 200 });
    }) as typeof fetch;
  const updater = (f: typeof fetch, installed: string[] = [], selfInstall = true) =>
    new Updater({ current: '0.2.0', latestUrl: 'https://servicio.example/repos/yo/minigit/releases/latest', downloadDir: path.join(tmp, 'descargas'), selfInstall, runInstaller: (file) => void installed.push(file), fetch: f });

  before(async () => {
    tmp = await mkdtemp(path.join(tmpdir(), 'minigit actualizar '));
  });
  after(() => rm(tmp, { recursive: true, force: true }));

  it('compara versiones por números', () => {
    assert.equal(isNewer('v0.10.0', '0.9.9'), true);
    assert.equal(isNewer('v1.0.0', '1.0.0'), false);
    assert.equal(isNewer('0.1.9', '0.2.0'), false);
  });

  it('sin releases publicadas, o con una igual o más vieja, no hay nada que instalar', async () => {
    assert.equal((await updater(fake(404)).check()).available, null);
    assert.equal((await updater(fake(release({ tag_name: 'v0.2.0' }))).check()).available, null);
    assert.equal((await updater(fake(release({ tag_name: 'v0.1.5' }))).check()).available, null);
    assert.equal((await updater(fake(release({ draft: true }))).check()).available, null, 'un borrador no cuenta');
  });

  it('una más nueva: la dice con su página, la descarga, comprueba su huella y la instala', async () => {
    const installed: string[] = [];
    const u = updater(fake(release()), installed);
    const s = await u.check();
    assert.deepEqual([s.available, s.page, s.canInstall, s.error], ['0.3.0', 'https://github.com/Serberar/minigit/releases/tag/v0.3.0', true, null]);
    const after = await u.install();
    assert.equal(after.installing, true);
    assert.equal(installed.length, 1);
    assert.deepEqual(await readFile(installed[0]!), exe);
  });

  it('una descarga que no coincide con la huella publicada no se instala ni se queda en el disco', async () => {
    const installed: string[] = [];
    const u = updater(fake(release({ tag_name: 'v0.4.0' }), Buffer.from('otra cosa')), installed);
    await u.check();
    await assert.rejects(u.install(), /huella SHA-256 distinta/);
    assert.deepEqual(installed, []);
    assert.equal(u.status().installing, false, 'se puede volver a intentar');
    assert.ok(!readdirSync(path.join(tmp, 'descargas')).some((f) => f.includes('0.4.0')), 'no queda el archivo a medias');
  });

  it('sin huella o sin ser el .exe, solo se avisa (se descarga a mano desde su página)', async () => {
    const sinHuella = updater(fake(release({ assets: [{ name: 'Minigit.exe', browser_download_url: 'https://x/y' }] })));
    assert.equal((await sinHuella.check()).canInstall, false);
    await assert.rejects(sinHuella.install(), /huella/);
    const desarrollo = updater(fake(release()), [], false);
    assert.equal((await desarrollo.check()).canInstall, false);
    await assert.rejects(desarrollo.install(), /no se puede actualizar sola/);
  });

  it('si la instalación no llega a hacerse, se puede reintentar; y las descargas viejas se borran', async () => {
    const installed: string[] = [];
    const u = new Updater({ current: '0.2.0', latestUrl: 'https://x.example/releases/latest', downloadDir: path.join(tmp, 'reintento'), selfInstall: true, runInstaller: (f) => void installed.push(f), fetch: fake(release({ tag_name: 'v0.5.0' })), installTimeoutMs: 50 });
    await u.check();
    assert.equal((await u.install()).installing, true);
    await new Promise((r) => setTimeout(r, 120));
    assert.equal(u.status().installing, false);
    assert.match(u.status().error ?? '', /no llegó a instalarse/);
    assert.equal(readdirSync(path.join(tmp, 'reintento')).length, 1);
    await u.cleanup();
    assert.deepEqual(readdirSync(path.join(tmp, 'reintento')), []);
  });

  it('sin conexión lo dice, sin romper nada', async () => {
    const u = updater((async () => {
      throw new Error('getaddrinfo ENOTFOUND api.github.com');
    }) as typeof fetch);
    const s = await u.check();
    assert.equal(s.available, null);
    assert.match(s.error ?? '', /No se pudo comprobar/);
    assert.ok(!existsSync(path.join(tmp, 'nada')));
  });
});
