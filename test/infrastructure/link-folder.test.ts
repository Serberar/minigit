import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { GitLocalWorkspace } from '../../src/infrastructure/out/git/local-workspace.ts';
import { runGit } from '../../src/infrastructure/out/git/run-git.ts';

// "Hazlo por mí" con git de verdad: la vista previa de una carpeta, el primer commit y la subida a Minigit.
describe('conectar una carpeta con git real', () => {
  let tmp: string;
  let gitconfig: string;
  const ws = new GitLocalWorkspace();
  const git = async (cwd: string, ...a: string[]) => {
    const r = await runGit(a, { cwd });
    assert.equal(r.code, 0, `git ${a.join(' ')}: ${r.stderr}`);
    return r.stdout.trim();
  };
  const files = async (dir: string, list: Record<string, string>) => {
    for (const [name, content] of Object.entries(list)) {
      await mkdir(path.dirname(path.join(dir, name)), { recursive: true });
      await writeFile(path.join(dir, name), content);
    }
  };

  before(async () => {
    tmp = await mkdtemp(path.join(tmpdir(), 'minigit carpeta '));
    gitconfig = path.join(tmp, 'gitconfig');
    await writeFile(gitconfig, '[user]\n\tname = Ana\n\temail = ana@example.invalid\n');
    Object.assign(process.env, { GIT_CONFIG_GLOBAL: gitconfig, GIT_CONFIG_NOSYSTEM: '1' });
  });
  after(() => rm(tmp, { recursive: true, force: true }));

  it('vista previa sin git: cuenta lo que se guardaría y avisa de node_modules y contraseñas, sin tocar la carpeta', async () => {
    const dir = path.join(tmp, 'sin git');
    await files(dir, { 'index.html': 'hola', 'src/app.js': 'x', '.env': 'TOKEN=1', 'node_modules/lib/a.js': 'a', 'node_modules/lib/b.js': 'b' });
    const p = await ws.previewFolder(dir);
    assert.deepEqual([p.exists, p.isRepo, p.insideRepo, p.files], [true, false, null, 5]);
    assert.equal(p.warnings.length, 2);
    assert.match(p.warnings[0]!, /node_modules \(2 archivos\)/);
    assert.match(p.warnings[1]!, /\.env/);
    assert.equal((await runGit(['-C', dir, 'rev-parse', '--git-dir'])).code === 0, false, 'la vista previa no crea .git');
    // Con un .gitignore, lo ignorado no cuenta ni avisa.
    await files(dir, { '.gitignore': 'node_modules\n.env\n' });
    const q = await ws.previewFolder(dir);
    assert.deepEqual([q.files, q.warnings], [3, []]);
    assert.deepEqual((await ws.previewFolder(path.join(tmp, 'no existe'))).exists, false);
  });

  it('primer commit y subida de todas las ramas y etiquetas; carpeta dentro de otro proyecto', async () => {
    const dir = path.join(tmp, 'sin git');
    const minigit = path.join(tmp, 'minigit.git');
    await git(tmp, 'init', '-q', '--bare', '--initial-branch=main', minigit);
    await ws.initWithCommit(dir, 'Primer commit');
    assert.equal(await git(dir, 'log', '-1', '--format=%s'), 'Primer commit');
    assert.equal(await git(dir, 'branch', '--show-current'), 'main');
    assert.equal(await git(dir, 'ls-files', 'node_modules'), '', 'respeta el .gitignore');
    await git(dir, 'tag', 'v1');
    await git(dir, 'branch', 'otra');
    await ws.setRemote(dir, 'origin', minigit);
    await ws.pushAll(dir, 'origin');
    assert.deepEqual((await git(minigit, 'for-each-ref', '--format=%(refname)')).split('\n').sort(), ['refs/heads/main', 'refs/heads/otra', 'refs/tags/v1']);
    assert.equal(await git(dir, 'rev-parse', '--abbrev-ref', 'main@{upstream}'), 'origin/main', 'main sigue a Minigit');
    const repo = await ws.previewFolder(dir);
    assert.deepEqual([repo.isRepo, repo.branch, repo.remotes.map((r) => r.name)], [true, 'main', ['origin']]);
    const inside = await ws.previewFolder(path.join(dir, 'src'));
    assert.equal((await realpath(inside.insideRepo!)).toLowerCase(), (await realpath(dir)).toLowerCase());
  });

  it('una historia distinta se rechaza con un motivo claro; sin nombre de git, se dice dónde ponerlo', async () => {
    const other = path.join(tmp, 'otra historia');
    await files(other, { 'a.txt': 'otra' });
    await ws.initWithCommit(other, 'Otro');
    await ws.setRemote(other, 'origin', path.join(tmp, 'minigit.git'));
    await assert.rejects(ws.pushAll(other, 'origin'), /historia distinta/);
    const anon = path.join(tmp, 'sin nombre');
    await files(anon, { 'a.txt': 'x' });
    await writeFile(gitconfig, '');
    try {
      await assert.rejects(ws.initWithCommit(anon, 'x'), /Falta tu nombre y correo de git/);
    } finally {
      await writeFile(gitconfig, '[user]\n\tname = Ana\n\temail = ana@example.invalid\n');
    }
  });
});
