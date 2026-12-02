import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { GitLocalWorkspace } from '../../src/infrastructure/out/git/local-workspace.ts';
import { runGit } from '../../src/infrastructure/out/git/run-git.ts';

// Estado y acciones de un proyecto con git de verdad: un remoto y dos clones (el nuestro y el de "otra persona").
describe('estado y acciones de un proyecto con git real', () => {
  let tmp: string;
  let remote: string;
  let mine: string;
  let theirs: string;
  const ws = new GitLocalWorkspace();
  const git = async (cwd: string, ...a: string[]) => {
    const r = await runGit(a, { cwd });
    assert.equal(r.code, 0, `git ${a.join(' ')}: ${r.stderr}`);
    return r.stdout.trim();
  };
  const commit = async (dir: string, file: string, content: string, message = file) => {
    await writeFile(path.join(dir, file), content);
    await git(dir, 'add', '-A');
    await git(dir, 'commit', '-q', '-m', message);
  };

  before(async () => {
    tmp = await mkdtemp(path.join(tmpdir(), 'minigit estado '));
    await writeFile(path.join(tmp, 'gitconfig'), '[user]\n\tname = Ana\n\temail = ana@example.invalid\n');
    Object.assign(process.env, { GIT_CONFIG_GLOBAL: path.join(tmp, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1' });
    remote = path.join(tmp, 'remoto.git');
    await git(tmp, 'init', '-q', '--bare', '--initial-branch=main', remote);
    mine = path.join(tmp, 'mio');
    theirs = path.join(tmp, 'suyo');
    await git(tmp, 'clone', '-q', remote, mine);
    await git(mine, 'checkout', '-q', '-b', 'main');
    await commit(mine, 'a.txt', 'uno\n');
    await commit(mine, 'b.txt', 'b\n');
    await git(mine, 'push', '-q', '-u', 'origin', 'main');
    await git(tmp, 'clone', '-q', remote, theirs);
  });

  after(() => rm(tmp, { recursive: true, force: true }));

  it('ve cambios, archivos nuevos y renombrados, y lo que va por delante o por detrás', async () => {
    await commit(theirs, 'c.txt', 'de otra persona\n', 'Su cambio');
    await git(theirs, 'push', '-q', 'origin', 'main');
    await commit(mine, 'd.txt', 'mío\n', 'Mi cambio');
    await writeFile(path.join(mine, 'a.txt'), 'uno cambiado\n');
    await writeFile(path.join(mine, 'nuevo [1].txt'), 'nuevo\n');
    await git(mine, 'mv', 'b.txt', 'b2.txt');
    const s = await ws.status(mine, true);
    assert.equal(s.branch, 'main');
    assert.equal(s.upstream, 'origin/main');
    assert.deepEqual([s.ahead, s.behind, s.offline], [1, 1, false]);
    assert.deepEqual(s.incoming, ['Su cambio']);
    assert.deepEqual(s.outgoing, ['Mi cambio']);
    const byFile = Object.fromEntries(s.changes.map((c) => [c.file, c]));
    assert.equal(byFile['a.txt']?.code, 'M');
    assert.equal(byFile['nuevo [1].txt']?.code, '??');
    assert.deepEqual([byFile['b2.txt']?.code, byFile['b2.txt']?.from], ['R', 'b.txt']);
  });

  it('los últimos commits marcan los que faltan por subir, y enseña qué cambió en cada archivo', async () => {
    const s = await ws.status(mine, false);
    assert.deepEqual(s.recent.slice(0, 2).map((c) => [c.subject, c.pushed]), [['Mi cambio', false], ['b.txt', true]]);
    const changed = await ws.diffFile(mine, 'a.txt');
    assert.match(changed.text, /^@@/);
    assert.match(changed.text, /-uno\n\+uno cambiado/);
    const added = await ws.diffFile(mine, 'nuevo [1].txt');
    assert.match(added.text, /\+nuevo/);
    await writeFile(path.join(mine, 'binario.bin'), Buffer.from([0, 1, 2, 0, 3]));
    assert.equal((await ws.diffFile(mine, 'binario.bin')).binary, true);
    await rm(path.join(mine, 'binario.bin'));
    await assert.rejects(ws.diffFile(mine, '../fuera.txt'), /no tiene cambios/);
  });

  it('ignora en este ordenador un archivo con caracteres especiales, sin tocar el repositorio', async () => {
    await ws.ignoreLocally(mine, ['nuevo [1].txt']);
    const s = await ws.status(mine, false);
    assert.ok(!s.changes.some((c) => c.file === 'nuevo [1].txt'));
    assert.match(await readFile(path.join(mine, '.git', 'info', 'exclude'), 'utf8'), /\/nuevo \\\[1\\\]\.txt/);
    await assert.rejects(ws.ignoreLocally(mine, ['otro.txt']), /Sin cambios/);
  });

  it('descarta solo archivos con cambios, incluido un renombrado', async () => {
    await assert.rejects(ws.discardFile(mine, '../remoto.git/HEAD'), /no tiene cambios/);
    await ws.discardFile(mine, 'b2.txt');
    assert.ok(existsSync(path.join(mine, 'b.txt')) && !existsSync(path.join(mine, 'b2.txt')));
    await ws.discardFile(mine, 'a.txt');
    assert.equal(await readFile(path.join(mine, 'a.txt'), 'utf8'), 'uno\n');
    assert.deepEqual((await ws.status(mine, false)).changes, []);
  });

  it('trae lo nuevo (rebase) y sube lo suyo, aunque alguien haya subido antes', async () => {
    await ws.pull(mine);
    let s = await ws.status(mine, true);
    assert.deepEqual([s.ahead, s.behind], [1, 0]);
    await commit(theirs, 'e.txt', 'otra vez\n', 'Otro suyo');
    await git(theirs, 'push', '-q', 'origin', 'main');
    await writeFile(path.join(mine, 'f.txt'), 'nuevo mío\n');
    await ws.commitAndPush(mine, 'Mi segundo cambio');
    s = await ws.status(mine, true);
    assert.deepEqual([s.ahead, s.behind, s.changes.length], [0, 0, 0]);
    assert.equal(await git(remote, 'log', '-1', '--format=%s', 'main'), 'Mi segundo cambio');
  });

  it('si traer lo nuevo choca con lo suyo, lo deja todo como estaba', async () => {
    await git(theirs, 'pull', '-q', '--rebase');
    await commit(theirs, 'a.txt', 'suyo\n', 'Toca a.txt');
    await git(theirs, 'push', '-q', 'origin', 'main');
    await commit(mine, 'a.txt', 'mío\n', 'También toca a.txt');
    const before = await git(mine, 'rev-parse', 'HEAD');
    await assert.rejects(ws.pull(mine), /no se pueden juntar solos/);
    assert.equal(await git(mine, 'rev-parse', 'HEAD'), before);
    assert.ok(!existsSync(path.join(mine, '.git', 'rebase-merge')) && !existsSync(path.join(mine, '.git', 'rebase-apply')), 'sin rebase a medias');
  });
});
