import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { platformId } from '../../src/domain/platform.ts';
import { branchName, commitSha, mirrorName, remoteUrl } from '../../src/domain/values.ts';
import { GitRemote } from '../../src/infrastructure/out/git/git-remote.ts';
import { runGit } from '../../src/infrastructure/out/git/run-git.ts';

const noCredentials = { authHeader: () => null, secrets: () => [] };

describe('GitRemote', () => {
  let tmp: string;
  let sha: string;
  let remote: string;
  const env = () => ({ ...process.env, GIT_CONFIG_GLOBAL: path.join(tmp, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1' });

  before(async () => {
    tmp = await mkdtemp(path.join(tmpdir(), 'minigit git '));
    await writeFile(path.join(tmp, 'gitconfig'), '[user]\n\tname = x\n\temail = x@x\n');
    Object.assign(process.env, { GIT_CONFIG_GLOBAL: path.join(tmp, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1' });
    const repos = path.join(tmp, 'repos');
    await runGit(['init', '-q', '--bare', path.join(repos, 'm.git')], { env: env() });
    remote = path.join(tmp, 'plataforma.git');
    await runGit(['init', '-q', '--bare', remote], { env: env() });
    const work = path.join(tmp, 'trabajo');
    await runGit(['init', '-q', work], { env: env() });
    await writeFile(path.join(work, 'a.txt'), 'a');
    await runGit(['add', '.'], { cwd: work, env: env() });
    await runGit(['commit', '-q', '-m', 'a'], { cwd: work, env: env() });
    sha = (await runGit(['rev-parse', 'HEAD'], { cwd: work, env: env() })).stdout.trim();
    await runGit(['push', '-q', path.join(repos, 'm.git'), 'HEAD:refs/heads/main'], { cwd: work, env: env() });
  });

  after(() => rm(tmp, { recursive: true, force: true }));

  const request = () => ({
    mirror: mirrorName('m'),
    platform: platformId('local'),
    remote: remoteUrl(remote),
    branch: branchName('main'),
    commit: commitSha(sha),
  });

  it('por defecto no permite rutas locales: solo https y ssh', async () => {
    const git = new GitRemote({ reposDir: path.join(tmp, 'repos'), credentials: noCredentials });
    const outcome = await git.push(request());
    assert.equal(outcome.result, 'failed');
    assert.match(outcome.detail, /transport 'file' not allowed/);
    assert.ok(!outcome.detail.includes(path.join(tmp, 'repos')), 'no muestra rutas internas');
  });

  it('no usa ni borra las credenciales guardadas del sistema', async () => {
    const log = path.join(tmp, 'gestor-usado.txt').split(path.sep).join('/');
    const helper = path.join(tmp, 'gestor.sh').split(path.sep).join('/');
    await writeFile(helper, `#!/bin/sh\necho "$1" >> '${log}'\necho username=u\necho password=guardada\n`);
    await writeFile(
      path.join(tmp, 'gitconfig'),
      `[user]\n\tname = x\n\temail = x@x\n[credential]\n\thelper = !sh '${helper}'\n`,
    );
    const platform = createServer((_req, res) => {
      res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="x"' });
      res.end();
    });
    await new Promise<void>((resolve) => platform.listen(0, '127.0.0.1', resolve));
    const port = (platform.address() as AddressInfo).port;
    const git = new GitRemote({ reposDir: path.join(tmp, 'repos'), credentials: noCredentials, allowedProtocols: ['http'] });
    const outcome = await git.push({ ...request(), remote: remoteUrl(`http://127.0.0.1:${port}/u/r.git`) });
    platform.close();
    await writeFile(path.join(tmp, 'gitconfig'), '[user]\n\tname = x\n\temail = x@x\n');
    assert.equal(outcome.result, 'failed');
    assert.ok(!existsSync(log), 'el gestor de credenciales no se llama');
  });

  it('ignora GIT_DIR y otras variables de git heredadas', async () => {
    const other = path.join(tmp, 'otro.git');
    await runGit(['init', '-q', '--bare', other], { env: env() });
    process.env['GIT_DIR'] = other;
    process.env['GIT_CONFIG_PARAMETERS'] = "'core.hookspath'='/inyectado'";
    try {
      const git = new GitRemote({ reposDir: path.join(tmp, 'repos'), credentials: noCredentials, allowedProtocols: ['file'] });
      const outcome = await git.push(request());
      assert.equal(outcome.result, 'ok', outcome.detail);
    } finally {
      delete process.env['GIT_DIR'];
      delete process.env['GIT_CONFIG_PARAMETERS'];
    }
  });

  it('con el protocolo permitido, envía el commit', async () => {
    const git = new GitRemote({ reposDir: path.join(tmp, 'repos'), credentials: noCredentials, allowedProtocols: ['file'] });
    const outcome = await git.push(request());
    assert.equal(outcome.result, 'ok', outcome.detail);
  });

  it('con lease sustituye la rama solo si sigue en el commit esperado', async () => {
    const git = new GitRemote({ reposDir: path.join(tmp, 'repos'), credentials: noCredentials, allowedProtocols: ['file'] });
    // La plataforma tiene otra historia en "lease".
    const other = path.join(tmp, 'otra');
    await runGit(['init', '-q', other], { env: env() });
    await writeFile(path.join(other, 'b.txt'), 'b');
    await runGit(['add', '.'], { cwd: other, env: env() });
    await runGit(['commit', '-q', '-m', 'b'], { cwd: other, env: env() });
    const theirs = (await runGit(['rev-parse', 'HEAD'], { cwd: other, env: env() })).stdout.trim();
    await runGit(['push', '-q', remote, 'HEAD:refs/heads/lease'], { cwd: other, env: env() });
    const head = async () => (await runGit(['rev-parse', 'refs/heads/lease'], { cwd: remote, env: env() })).stdout.trim();
    const req = { ...request(), branch: branchName('lease') };

    assert.equal((await git.push(req)).result, 'rejected', 'sin lease no se fuerza');
    assert.equal((await git.push({ ...req, lease: commitSha(sha) })).result, 'rejected', 'lease distinto: no');
    assert.equal((await git.push({ ...req, lease: null })).result, 'rejected', 'lease "no existe": no');
    assert.equal(await head(), theirs);
    const ok = await git.push({ ...req, lease: commitSha(theirs) });
    assert.equal(ok.result, 'ok', ok.detail);
    assert.equal(await head(), sha);
    const created = await git.push({ ...req, branch: branchName('nueva-lease'), lease: null });
    assert.equal(created.result, 'ok', 'lease null crea la rama si no existe');
  });
});
