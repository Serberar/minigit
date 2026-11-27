import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { after, before, describe, it } from 'node:test';
import type { Minigit } from '../../src/application/ports/in/minigit.ts';
import { platformId } from '../../src/domain/platform.ts';
import { branchName, commitSha, mirrorName, remoteUrl } from '../../src/domain/values.ts';
import { createMinigit } from '../../src/bootstrap.ts';
import { loadConfig } from '../../src/infrastructure/config/config.ts';
import { loadSecrets, type Secrets } from '../../src/infrastructure/config/secrets.ts';
import { GitRemote } from '../../src/infrastructure/out/git/git-remote.ts';
import { runGit } from '../../src/infrastructure/out/git/run-git.ts';
import { LocalConnector } from '../support/local-connector.ts';

const lfsInstalled = (await runGit(['lfs', 'version'])).code === 0;

// Git LFS de punta a punta: el servidor LFS de Minigit, la réplica de los archivos en las plataformas y su
// llegada desde ellas. Necesita git-lfs instalado.
describe('Git LFS', { skip: !lfsInstalled && 'git-lfs no está instalado' }, () => {
  let tmp: string;
  let server: Server;
  let app: Minigit;
  let base: string;
  let secrets: Secrets;
  let repos: string;
  const remotes: Record<string, string> = {};
  const git = (cwd: string, ...args: string[]) => runGit(args, { cwd });
  const ok = async (cwd: string, ...args: string[]) => {
    const r = await git(cwd, ...args);
    assert.equal(r.code, 0, `git ${args.join(' ')}: ${r.stderr}`);
    return r.stdout.trim();
  };
  const call = async (method: string, p: string, body?: unknown) => {
    const res = await fetch(`${base}${p}`, {
      method,
      headers: { Authorization: `Bearer ${secrets.apiToken}`, 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: res.status, body: (await res.json()) as any };
  };
  const until = async (check: () => Promise<boolean>) => {
    for (let i = 0; i < 150; i++) {
      if (await check()) return;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error('no llegó a pasar');
  };
  const oidOf = (content: Buffer) => createHash('sha256').update(content).digest('hex');
  const lfsObject = (repo: string, oid: string) => path.join(repo, 'lfs', 'objects', oid.slice(0, 2), oid.slice(2, 4), oid);
  const authed = (mirror: string) => `http://minigit:${encodeURIComponent(secrets.apiToken)}@${base.slice('http://'.length)}/git/${mirror}.git`;
  const basic = () => `Basic ${Buffer.from(`minigit:${secrets.apiToken}`).toString('base64')}`;
  const bareRemote = async (name: string) => {
    const p = path.join(tmp, 'r', `${name}.git`);
    await ok(tmp, 'init', '-q', '--bare', '--initial-branch=main', p);
    remotes[name] = p;
    return p;
  };
  let n = 0;
  // Un clon de trabajo con un archivo grande en Git LFS.
  const lfsWork = async (from: string | null) => {
    const w = path.join(tmp, `w${n++}`);
    if (from) await ok(tmp, 'clone', '-q', from, w);
    else {
      await ok(tmp, 'init', '-q', '--initial-branch=main', w);
      await ok(w, 'lfs', 'track', '*.bin');
    }
    return w;
  };
  const addBlob = async (w: string, name: string) => {
    const content = Buffer.from(`contenido ${name} ${Math.random()}`.repeat(200));
    await writeFile(path.join(w, name), content);
    await ok(w, 'add', '.');
    await ok(w, 'commit', '-q', '-m', name);
    return oidOf(content);
  };

  before(async () => {
    tmp = await mkdtemp(path.join(tmpdir(), 'minigit lfs '));
    // Sin la configuración del sistema, los filtros de git-lfs van en la global de la prueba.
    await writeFile(
      path.join(tmp, 'gitconfig'),
      '[user]\n\tname = x\n\temail = x@x\n[filter "lfs"]\n\tclean = git-lfs clean -- %f\n\tsmudge = git-lfs smudge -- %f\n\tprocess = git-lfs filter-process\n\trequired = true\n[lfs]\n\tlocksverify = false\n',
    );
    Object.assign(process.env, { GIT_CONFIG_GLOBAL: path.join(tmp, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1' });
    const probe = createServer();
    await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
    const port = (probe.address() as AddressInfo).port;
    await new Promise((resolve) => probe.close(resolve));
    base = `http://127.0.0.1:${port}`;
    const config = loadConfig({ MINIGIT_PORT: String(port), MINIGIT_DATA_DIR: 'data', MINIGIT_MAX_PUSH_MB: '1' }, tmp);
    secrets = await loadSecrets(config);
    ({ server, app } = createMinigit({
      config,
      secrets,
      gitProtocols: ['file'],
      connectors: [new LocalConnector('github', 'GitHub'), new LocalConnector('gitlab', 'GitLab')],
    }));
    await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
    repos = path.join(tmp, 'data', 'repos');
    await call('POST', '/api/mirrors', {
      name: 'demo',
      targets: [
        { platform: 'github', remote: await bareRemote('github') },
        { platform: 'gitlab', remote: await bareRemote('gitlab') },
      ],
    });
  });

  after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await rm(tmp, { recursive: true, force: true });
  });

  let firstOid = '';
  let firstContent: Buffer;

  it('un push por HTTP sube los archivos a Minigit y Minigit los replica en las plataformas', async () => {
    const w = await lfsWork(null);
    firstOid = await addBlob(w, 'grande.bin');
    firstContent = await readFile(path.join(w, 'grande.bin'));
    await ok(w, 'push', '-q', authed('demo'), 'main');
    assert.ok(existsSync(lfsObject(path.join(repos, 'demo.git'), firstOid)), 'Minigit guarda el archivo');
    await until(async () => existsSync(lfsObject(remotes['gitlab']!, firstOid)));
    assert.ok(existsSync(lfsObject(remotes['github']!, firstOid)));
    assert.equal((await call('GET', '/api/mirrors/demo')).body.branches[0].status, 'in_sync');
  });

  it('un clon por HTTP descarga los archivos de Minigit', async () => {
    const w = path.join(tmp, 'clon');
    await ok(tmp, 'clone', '-q', authed('demo'), w);
    assert.deepEqual(await readFile(path.join(w, 'grande.bin')), firstContent);
  });

  it('un archivo nuevo subido directamente a una plataforma llega a Minigit y a las demás', async () => {
    const w = await lfsWork(pathToFileURL(remotes['gitlab']!).href);
    const oid = await addBlob(w, 'desde-gitlab.bin');
    await ok(w, 'push', '-q', 'origin', 'main');
    const r = await app.reconcile.execute({ pollPlatforms: true });
    assert.deepEqual(r.errors, []);
    assert.equal(r.pulled, 1);
    assert.ok(existsSync(lfsObject(path.join(repos, 'demo.git'), oid)), 'Minigit lo trae');
    assert.ok(existsSync(lfsObject(remotes['github']!, oid)), 'y lo replica');
  });

  it('la primera migración trae los archivos de la plataforma de origen y los copia en las demás', async () => {
    const origin = await bareRemote('origen');
    const w = await lfsWork(null);
    const oid = await addBlob(w, 'migrado.bin');
    await ok(w, 'push', '-q', pathToFileURL(origin).href, 'main');
    const other = await bareRemote('destino-migracion');
    await call('POST', '/api/mirrors', { name: 'migrado', targets: [{ platform: 'github', remote: origin }, { platform: 'gitlab', remote: other }] });
    const r = await call('POST', '/api/mirrors/migrado/migrate', { source: 'github' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.ok(existsSync(lfsObject(path.join(repos, 'migrado.git'), oid)));
    assert.ok(existsSync(lfsObject(other, oid)));
    assert.equal(r.body.branches[0].status, 'in_sync');
  });

  it('git-lfs usa las credenciales del conector con una plataforma por HTTP', async () => {
    // La "plataforma" es otro espejo de este mismo Minigit, que exige el token.
    await call('POST', '/api/mirrors', {
      name: 'destino',
      targets: [
        { platform: 'github', remote: await bareRemote('d1') },
        { platform: 'gitlab', remote: await bareRemote('d2') },
      ],
    });
    const head = await ok(path.join(repos, 'demo.git'), 'rev-parse', 'refs/heads/main');
    const remote = new GitRemote({ reposDir: repos, credentials: { authHeader: () => basic(), secrets: () => [secrets.apiToken] }, allowedProtocols: ['http'] });
    const outcome = await remote.push({
      mirror: mirrorName('demo'),
      platform: platformId('http'),
      remote: remoteUrl(`${base}/git/destino.git`),
      branch: branchName('main'),
      commit: commitSha(head),
    });
    assert.equal(outcome.result, 'ok', outcome.detail);
    assert.ok(existsSync(lfsObject(path.join(repos, 'destino.git'), firstOid)), 'el archivo llegó con la cabecera del conector');
  });

  it('sin git-lfs en el servidor, un repositorio con archivos LFS no se replica a medias', async () => {
    const head = await ok(path.join(repos, 'demo.git'), 'rev-parse', 'refs/heads/main');
    const target = await bareRemote('sin-lfs');
    const remote = new GitRemote({ reposDir: repos, credentials: { authHeader: () => null, secrets: () => [] }, allowedProtocols: ['file'], lfs: false });
    const outcome = await remote.push({
      mirror: mirrorName('demo'),
      platform: platformId('github'),
      remote: remoteUrl(target),
      branch: branchName('main'),
      commit: commitSha(head),
    });
    assert.equal(outcome.result, 'failed');
    assert.match(outcome.detail, /git-lfs/);
    assert.equal((await git(target, 'rev-parse', '--verify', '-q', 'refs/heads/main')).stdout.trim(), '', 'no se envían los commits sin sus archivos');
  });

  describe('servidor LFS', () => {
    const batch = (body: unknown, auth = true) =>
      fetch(`${base}/git/demo.git/info/lfs/objects/batch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/vnd.git-lfs+json', Accept: 'application/vnd.git-lfs+json', ...(auth ? { Authorization: basic() } : {}) },
        body: JSON.stringify(body),
      });

    it('exige el token', async () => {
      assert.equal((await batch({ operation: 'download', objects: [] }, false)).status, 401);
      const res = await fetch(`${base}/git/demo.git/info/lfs/objects/${firstOid}`);
      assert.equal(res.status, 401);
    });

    it('responde a la API batch: descarga de lo que hay, subida de lo que falta', async () => {
      const missing = 'f'.repeat(64);
      const res = await batch({ operation: 'download', transfers: ['basic'], objects: [{ oid: firstOid, size: firstContent.length }, { oid: missing, size: 3 }] });
      assert.equal(res.status, 200);
      assert.match(res.headers.get('content-type') ?? '', /vnd\.git-lfs\+json/);
      const body = (await res.json()) as any;
      assert.equal(body.objects[0].actions.download.href, `${base}/git/demo.git/info/lfs/objects/${firstOid}`);
      assert.equal(body.objects[1].error.code, 404);
      const up = (await (await batch({ operation: 'upload', objects: [{ oid: firstOid, size: firstContent.length }, { oid: missing, size: 3 }] })).json()) as any;
      assert.equal(up.objects[0].actions, undefined, 'lo que ya está no se vuelve a subir');
      assert.ok(up.objects[1].actions.upload.href);
    });

    it('rechaza contenido que no corresponde al identificador y no lo guarda', async () => {
      const oid = oidOf(Buffer.from('verdadero'));
      const res = await fetch(`${base}/git/demo.git/info/lfs/objects/${oid}`, { method: 'PUT', headers: { Authorization: basic() }, body: 'falso' });
      assert.equal(res.status, 422);
      assert.ok(!existsSync(lfsObject(path.join(repos, 'demo.git'), oid)));
      const good = await fetch(`${base}/git/demo.git/info/lfs/objects/${oid}`, { method: 'PUT', headers: { Authorization: basic() }, body: 'verdadero' });
      assert.equal(good.status, 200);
      assert.ok(existsSync(lfsObject(path.join(repos, 'demo.git'), oid)));
    });

    it('limita el tamaño, valida los objetos y no ofrece lo que no tiene', async () => {
      const big = Buffer.alloc(1024 * 1024 + 10, 1);
      const put = await fetch(`${base}/git/demo.git/info/lfs/objects/${oidOf(big)}`, { method: 'PUT', headers: { Authorization: basic() }, body: big });
      assert.equal(put.status, 413);
      const body = (await (await batch({ operation: 'upload', objects: [{ oid: 'a'.repeat(64), size: 10 * 1024 * 1024 }, { oid: '../../x', size: 1 }, { oid: 'A'.repeat(64), size: -1 }] })).json()) as any;
      assert.deepEqual(body.objects.map((o: any) => o.error?.code), [422, 422, 422]);
      assert.equal((await batch({ operation: 'borrar', objects: [] })).status, 422);
      assert.equal((await fetch(`${base}/git/demo.git/info/lfs/objects/${'e'.repeat(64)}`, { headers: { Authorization: basic() } })).status, 404);
      assert.equal((await fetch(`${base}/git/demo.git/info/lfs/locks/verify`, { method: 'POST', headers: { Authorization: basic() } })).status, 404);
      assert.equal((await fetch(`${base}/git/nada.git/info/lfs/objects/batch`, { method: 'POST', headers: { Authorization: basic() } })).status, 404);
    });
  });
});
