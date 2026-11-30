import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createMinigit } from '../../src/bootstrap.ts';
import { loadConfig } from '../../src/infrastructure/config/config.ts';
import { loadSecrets, type Secrets } from '../../src/infrastructure/config/secrets.ts';
import { runGit } from '../../src/infrastructure/out/git/run-git.ts';
import { LocalConnector } from '../support/local-connector.ts';

// El explorador con git real y la API: ramas, etiquetas, historia, cambios, carpetas, archivos y descargas.
describe('explorador del repositorio con git real', () => {
  let tmp: string;
  let server: Server;
  let close: () => void;
  let base: string;
  let secrets: Secrets;
  const sha: Record<string, string> = {};
  const git = async (cwd: string, ...args: string[]) => {
    const r = await runGit(args, { cwd });
    assert.equal(r.code, 0, `git ${args.join(' ')}: ${r.stderr}`);
    return r.stdout.trim();
  };
  const get = async (p: string) => {
    const res = await fetch(`${base}/api/mirrors/demo/${p}`, { headers: { Authorization: `Bearer ${secrets.apiToken}` } });
    return { status: res.status, body: (await res.json().catch(() => null)) as any };
  };

  before(async () => {
    tmp = await mkdtemp(path.join(tmpdir(), 'minigit explorar '));
    await writeFile(path.join(tmp, 'gitconfig'), '[user]\n\tname = Ana\n\temail = ana@example.invalid\n');
    Object.assign(process.env, { GIT_CONFIG_GLOBAL: path.join(tmp, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1' });
    const config = loadConfig({ MINIGIT_DATA_DIR: 'datos' }, tmp);
    secrets = await loadSecrets(config);
    ({ server, close } = createMinigit({ config, secrets, gitProtocols: ['file'], connectors: [new LocalConnector('uno', 'Uno'), new LocalConnector('dos', 'Dos')] }));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    for (const p of ['uno', 'dos']) await git(tmp, 'init', '-q', '--bare', path.join(tmp, 'r', `${p}.git`));
    await fetch(`${base}/api/mirrors`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${secrets.apiToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'demo', targets: ['uno', 'dos'].map((p) => ({ platform: p, remote: path.join(tmp, 'r', `${p}.git`) })) }),
    });

    const w = path.join(tmp, 'w');
    await git(tmp, 'init', '-q', '--initial-branch=main', w);
    const put = async (file: string, content: string | Buffer) => {
      mkdirSync(path.dirname(path.join(w, file)), { recursive: true });
      await writeFile(path.join(w, file), content);
    };
    // Cada commit, un minuto después del anterior: así el orden de la historia no depende de la velocidad.
    let minute = 0;
    const tick = () => {
      const at = `2026-01-01T10:${String(minute++).padStart(2, '0')}:00Z`;
      Object.assign(process.env, { GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at });
    };
    const commit = async (key: string, message: string) => {
      tick();
      await git(w, 'add', '-A');
      await git(w, 'commit', '-q', '-m', message);
      sha[key] = await git(w, 'rev-parse', 'HEAD');
    };
    await put('README.md', '# Demo\n\nHola.\n');
    await put('src/app.ts', 'export const a = 1;\n');
    await put('ñandú con espacios.txt', 'acentos\n');
    await put('-raro.txt', 'empieza por guion\n');
    await commit('root', 'Primer commit');
    await put('src/app.ts', 'export const a = 2;\nexport const b = 3;\n');
    await git(w, 'mv', 'README.md', 'LEEME.md');
    await put('imagen.bin', Buffer.from([0, 1, 2, 3, 0, 255]));
    await put('grande.txt', 'x'.repeat(1024 * 1024 + 100));
    await put('lfs.dat', `version https://git-lfs.example/spec/v1\noid sha256:${'a'.repeat(64)}\nsize 12345\n`);
    await commit('second', 'Cambios variados\n\nCon un cuerpo de mensaje.');
    await git(w, 'rm', '-q', '--', '-raro.txt');
    await commit('third', 'Borra el raro');
    await git(w, 'tag', 'ligera', sha['root']!);
    await git(w, 'tag', '-a', 'v1', '-m', 'Versión 1', sha['second']!);
    await git(w, 'checkout', '-q', '-b', 'tema', sha['root']!);
    await put('tema.txt', 'tema\n');
    await commit('topic', 'En la rama tema');
    await git(w, 'checkout', '-q', 'main');
    tick();
    await git(w, 'merge', '-q', '--no-ff', '-m', 'Fusiona tema', 'tema');
    sha['merge'] = await git(w, 'rev-parse', 'HEAD');
    delete process.env['GIT_AUTHOR_DATE'];
    delete process.env['GIT_COMMITTER_DATE'];
    await git(w, 'push', '-q', path.join(tmp, 'datos', 'repos', 'demo.git'), 'main', 'tema', 'v1', 'ligera');
  });

  after(async () => {
    await new Promise((resolve) => server.close(resolve));
    close();
    await rm(tmp, { recursive: true, force: true });
  });

  it('ramas y etiquetas (las anotadas, con su commit)', async () => {
    const { body } = await get('refs');
    assert.equal(body.defaultBranch, 'main');
    assert.deepEqual(body.branches.map((b: any) => b.name).sort(), ['main', 'tema']);
    const tags = Object.fromEntries(body.tags.map((t: any) => [t.name, t.commit]));
    assert.deepEqual(tags, { v1: sha['second'], ligera: sha['root'] });
  });

  it('historia por páginas, por rama y por ruta', async () => {
    const all = (await get('log')).body;
    assert.equal(all.ref, 'main');
    assert.deepEqual(all.commits.map((c: any) => c.subject), ['Fusiona tema', 'En la rama tema', 'Borra el raro', 'Cambios variados', 'Primer commit']);
    assert.equal(all.more, false);
    assert.deepEqual((await get('log?ref=tema')).body.commits.map((c: any) => c.sha), [sha['topic'], sha['root']]);
    assert.deepEqual((await get('log?path=src/app.ts')).body.commits.map((c: any) => c.sha), [sha['second'], sha['root']]);
    assert.deepEqual((await get(`log?ref=${sha['second']}&skip=1`)).body.commits.map((c: any) => c.sha), [sha['root']]);
    assert.deepEqual((await get('log?ref=v1')).body.commits.length, 2);
  });

  it('el detalle de un commit: archivos, cambios y diferencias', async () => {
    const { body } = await get(`commit?sha=${sha['second']!.slice(0, 10)}`);
    assert.equal(body.sha, sha['second']);
    assert.deepEqual(body.parents, [sha['root']]);
    assert.equal(body.message, 'Cambios variados\n\nCon un cuerpo de mensaje.');
    const files = Object.fromEntries(body.files.map((f: any) => [f.path, f]));
    assert.deepEqual([files['LEEME.md'].status, files['LEEME.md'].oldPath], ['R', 'README.md']);
    assert.deepEqual([files['src/app.ts'].status, files['src/app.ts'].additions, files['src/app.ts'].deletions], ['M', 2, 1]);
    assert.deepEqual([files['imagen.bin'].status, files['imagen.bin'].additions], ['A', null], 'binario sin líneas');
    assert.match(body.patch, /\+export const b = 3;/);
    assert.equal(body.truncated, false);
    const root = (await get(`commit?sha=${sha['root']}`)).body;
    assert.deepEqual(root.parents, []);
    assert.ok(root.files.some((f: any) => f.path === '-raro.txt' && f.status === 'A'), 'el primer commit, contra nada');
    const merge = (await get(`commit?sha=${sha['merge']}`)).body;
    assert.equal(merge.parents.length, 2);
    assert.deepEqual(merge.files.map((f: any) => f.path), ['tema.txt'], 'una fusión, contra su primer padre');
  });

  it('carpetas: primero las carpetas, con el README', async () => {
    const root = (await get('tree')).body;
    assert.equal(root.entries[0].name, 'src');
    assert.equal(root.entries[0].type, 'tree');
    assert.ok(root.entries.some((e: any) => e.name === 'ñandú con espacios.txt'));
    assert.equal(root.readme.path, 'LEEME.md');
    assert.match(root.readme.text, /# Demo/);
    assert.equal((await get('tree?ref=ligera')).body.readme.path, 'README.md', 'en otra versión');
    assert.deepEqual((await get('tree?path=src')).body.entries.map((e: any) => e.name), ['app.ts']);
  });

  it('archivos: texto, binario, grande y de Git LFS', async () => {
    assert.equal((await get('file?path=src/app.ts')).body.text, 'export const a = 2;\nexport const b = 3;\n');
    assert.equal((await get(`file?path=${encodeURIComponent('ñandú con espacios.txt')}`)).body.text, 'acentos\n');
    const bin = (await get('file?path=imagen.bin')).body;
    assert.deepEqual([bin.binary, bin.text, bin.size], [true, null, 6]);
    const big = (await get('file?path=grande.txt')).body;
    assert.equal(big.truncated, true);
    assert.equal(big.size, 1024 * 1024 + 100);
    assert.equal(big.text.length, 1024 * 1024);
    assert.deepEqual((await get('file?path=lfs.dat')).body.lfs, { oid: 'a'.repeat(64), size: 12345, present: false });
  });

  it('descarga un archivo tal cual, como adjunto', async () => {
    const res = await fetch(`${base}/api/mirrors/demo/raw?path=imagen.bin`, { headers: { Authorization: `Bearer ${secrets.apiToken}` } });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'application/octet-stream');
    assert.match(res.headers.get('content-disposition') ?? '', /^attachment; filename\*=UTF-8''imagen\.bin$/);
    assert.match(res.headers.get('content-security-policy') ?? '', /sandbox/);
    assert.deepEqual([...new Uint8Array(await res.arrayBuffer())], [0, 1, 2, 3, 0, 255]);
  });

  it('lo que no existe o no es válido, nunca un error interno', async () => {
    const cases: [string, number][] = [
      ['log?ref=--output=x', 400],
      ['log?ref=nada', 404],
      ['tree?path=../datos', 400],
      ['tree?path=src/app.ts', 404],
      ['file?path=src', 404],
      ['file?path=', 400],
      ['commit?sha=HEAD', 400],
      [`commit?sha=${'f'.repeat(40)}`, 404],
      ['raw?path=../../secrets/api-token', 400],
      ['refs?ref=x', 200],
    ];
    for (const [p, status] of cases) assert.equal((await get(p)).status, status, p);
    const other = await fetch(`${base}/api/mirrors/nada/refs`, { headers: { Authorization: `Bearer ${secrets.apiToken}` } });
    assert.equal(other.status, 404);
  });
});
