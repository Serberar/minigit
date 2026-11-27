import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { after, before, describe, it } from 'node:test';
import { platformId } from '../../src/domain/platform.ts';
import { branchName, commitSha, mirrorName, remoteUrl } from '../../src/domain/values.ts';
import { builtInConnectors, ConnectorRegistry } from '../../src/infrastructure/out/connectors/connector-registry.ts';
import { GitRemote } from '../../src/infrastructure/out/git/git-remote.ts';
import { runGit } from '../../src/infrastructure/out/git/run-git.ts';

// Pruebas contra las plataformas de verdad. Opcionales: solo se ejecutan para las plataformas con un
// repositorio de pruebas en MINIGIT_REAL_<CONECTOR>_REPO (por ejemplo MINIGIT_REAL_GITHUB_REPO o
// MINIGIT_REAL_GITHUB_TRABAJO_REPO) y las credenciales de siempre (GITHUB_TOKEN...).
//   npm run test:real
// Crean ramas, etiquetas y un webhook con nombres "minigit-prueba-..." y los borran al terminar. El
// repositorio debe existir y no usarse para nada más.

const registry = new ConnectorRegistry(builtInConnectors(process.env));
const envName = (id: string) => `MINIGIT_REAL_${id.toUpperCase().replace(/-/g, '_')}_REPO`;
const platforms = registry
  .list()
  .map((c) => ({ id: c.id, label: c.label, repo: process.env[envName(c.id)]?.trim() ?? '' }))
  .filter((p) => p.repo);
const lfsInstalled = (await runGit(['lfs', 'version'])).code === 0;

if (platforms.length === 0) {
  it('pruebas contra plataformas reales', { skip: 'define MINIGIT_REAL_<CONECTOR>_REPO y sus credenciales para ejecutarlas' }, () => undefined);
}

for (const platform of platforms) {
  describe(`${platform.label} de verdad (${platform.repo})`, () => {
    const id = randomBytes(4).toString('hex');
    const branch = `minigit-prueba-${id}`;
    const tag = `minigit-prueba-${id}`;
    const hookUrl = `https://minigit.invalid/webhooks/prueba/${id}`;
    let tmp: string;
    let reposDir: string;
    let bare: string;
    let work: string;
    let git: GitRemote;
    const created: { branches: Set<string>; tags: Set<string> } = { branches: new Set(), tags: new Set() };
    const ok = async (cwd: string, ...args: string[]) => {
      const r = await runGit(args, { cwd });
      assert.equal(r.code, 0, `git ${args.join(' ')}: ${r.stderr}`);
      return r.stdout.trim();
    };
    const target = (mirror = 'real') => ({ mirror: mirrorName(mirror), platform: platformId(platform.id), remote: remoteUrl(platform.repo) });
    const commit = async (file: string) => {
      await writeFile(path.join(work, file), `${file} ${id} ${Date.now()}`);
      await ok(work, 'add', '.');
      await ok(work, 'commit', '-q', '-m', file);
      // Al repositorio de Minigit por file://, para que git-lfs suba también sus archivos.
      await ok(work, 'push', '-q', '--force', pathToFileURL(bare).href, `HEAD:refs/heads/${branch}`);
      return ok(work, 'rev-parse', 'HEAD');
    };
    const remoteHead = async () => (await git.listRemoteBranches(target())).branches.get(branch) ?? null;

    before(async () => {
      assert.ok(registry.accepts(platform.id, platform.repo), `${platform.label} no acepta ${platform.repo}`);
      tmp = await mkdtemp(path.join(tmpdir(), 'minigit real '));
      await writeFile(
        path.join(tmp, 'gitconfig'),
        '[user]\n\tname = Minigit prueba\n\temail = minigit@example.invalid\n[filter "lfs"]\n\tclean = git-lfs clean -- %f\n\tsmudge = git-lfs smudge -- %f\n\tprocess = git-lfs filter-process\n\trequired = true\n[lfs]\n\tlocksverify = false\n',
      );
      Object.assign(process.env, { GIT_CONFIG_GLOBAL: path.join(tmp, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1' });
      reposDir = path.join(tmp, 'repos');
      bare = path.join(reposDir, 'real.git');
      await ok(tmp, 'init', '-q', '--bare', bare);
      await ok(tmp, 'init', '-q', '--bare', path.join(reposDir, 'otro.git'));
      work = path.join(tmp, 'trabajo');
      await ok(tmp, 'init', '-q', '--initial-branch=main', work);
      git = new GitRemote({ reposDir, credentials: registry, timeoutMs: 120_000 });
    });

    after(async () => {
      // Limpieza: lo que se creó y siga ahí (con lease, por si alguien lo cambió, no se toca).
      const branches = (await git.listRemoteBranches(target())).branches;
      for (const b of created.branches) {
        const sha = branches.get(b);
        if (sha) await git.deleteRemoteRef(target(), `refs/heads/${b}`, sha);
      }
      const tags = (await git.listRemoteTags(target())).tags;
      for (const t of created.tags) {
        const sha = tags.get(t);
        if (sha) await git.deleteRemoteRef(target(), `refs/tags/${t}`, sha);
      }
      if (registry.canAutomate(platform.id)) await registry.removeWebhook(platform.id, { remote: platform.repo, url: hookUrl }).catch(() => undefined);
      await rm(tmp, { recursive: true, force: true });
    });

    it('el token permite consultar el repositorio', async () => {
      const r = await git.listRemoteBranches(target());
      assert.equal(r.outcome.result, 'ok', r.outcome.detail);
    });

    it('crea una rama nueva', async () => {
      const sha = await commit('a.txt');
      created.branches.add(branch);
      const r = await git.push({ ...target(), branch: branchName(branch), commit: commitSha(sha) });
      assert.equal(r.result, 'ok', r.detail);
      assert.equal(await remoteHead(), sha);
    });

    it('un envío que no es un avance se clasifica como rechazado (divergencia), no como fallo', async () => {
      const before = await remoteHead();
      await ok(work, 'commit', '-q', '--amend', '-m', 'otra historia');
      await ok(work, 'push', '-q', '--force', pathToFileURL(bare).href, `HEAD:refs/heads/${branch}`);
      const other = await ok(work, 'rev-parse', 'HEAD');
      const r = await git.push({ ...target(), branch: branchName(branch), commit: commitSha(other) });
      assert.equal(r.result, 'rejected', r.detail);
      assert.equal(await remoteHead(), before, 'la plataforma no cambia');
    });

    it('con lease solo sustituye si la rama sigue donde se esperaba', async () => {
      const current = (await remoteHead())!;
      const ours = await ok(work, 'rev-parse', 'HEAD');
      const wrong = await git.push({ ...target(), branch: branchName(branch), commit: commitSha(ours), lease: commitSha(ours) });
      assert.equal(wrong.result, 'rejected', wrong.detail);
      const right = await git.push({ ...target(), branch: branchName(branch), commit: commitSha(ours), lease: commitSha(current) });
      assert.equal(right.result, 'ok', right.detail);
      assert.equal(await remoteHead(), ours);
    });

    it('trae una rama de la plataforma', async () => {
      const r = await git.fetchBranch(target('otro'), branchName(branch));
      assert.equal(r.outcome.result, 'ok', r.outcome.detail);
      assert.equal(r.commit, await remoteHead());
    });

    it('envía, lista y borra etiquetas', async () => {
      await ok(bare, 'tag', tag, `refs/heads/${branch}`);
      created.tags.add(tag);
      const pushed = await git.pushTags(target());
      assert.equal(pushed.result, 'ok', pushed.detail);
      const sha = (await git.listRemoteTags(target())).tags.get(tag);
      assert.ok(sha, 'la etiqueta está en la plataforma');
      const deleted = await git.deleteRemoteRef(target(), `refs/tags/${tag}`, sha);
      assert.equal(deleted.result, 'ok', deleted.detail);
      assert.equal((await git.listRemoteTags(target())).tags.get(tag), undefined);
    });

    it('replica archivos de Git LFS y los trae de vuelta', { skip: !lfsInstalled && 'git-lfs no está instalado' }, async () => {
      await ok(work, 'lfs', 'track', '*.bin');
      const sha = await commit('grande.bin');
      const r = await git.push({ ...target(), branch: branchName(branch), commit: commitSha(sha) });
      assert.equal(r.result, 'ok', r.detail);
      const fresh = await git.fetchBranch(target('otro'), branchName(branch));
      assert.equal(fresh.outcome.result, 'ok', fresh.outcome.detail);
      const oid = (await ok(work, 'lfs', 'ls-files', '-l')).split(/\s+/)[0]!;
      assert.ok(existsSync(path.join(reposDir, 'otro.git', 'lfs', 'objects', oid.slice(0, 2), oid.slice(2, 4), oid)), 'el archivo llegó');
    });

    it('usa la API: reconoce el repositorio existente y crea, actualiza y quita un webhook', { skip: !registry.canAutomate(platform.id) && 'sin token para la API' }, async () => {
      const parts = new URL(platform.repo).pathname.replace(/^\/+|\/+$/g, '').replace(/\.git$/, '').split('/');
      const name = parts.pop()!;
      const repo = await registry.createRepository(platform.id, { owner: parts.join('/'), name, private: true, description: '' });
      assert.equal(repo.created, false, 'no crea otro');
      assert.equal(await registry.ensureWebhook(platform.id, { remote: platform.repo, url: hookUrl, secret: randomBytes(24).toString('hex') }), 'created');
      assert.equal(await registry.ensureWebhook(platform.id, { remote: platform.repo, url: hookUrl, secret: randomBytes(24).toString('hex') }), 'updated');
      assert.equal(await registry.removeWebhook(platform.id, { remote: platform.repo, url: hookUrl }), 'removed');
      assert.equal(await registry.removeWebhook(platform.id, { remote: platform.repo, url: hookUrl }), 'absent');
    });

    it('borra la rama con lease', async () => {
      const sha = (await remoteHead())!;
      const r = await git.deleteRemoteRef(target(), `refs/heads/${branch}`, sha);
      assert.equal(r.result, 'ok', r.detail);
      assert.equal(await remoteHead(), null);
      created.branches.delete(branch);
    });

    it('nunca muestra el token en los mensajes', async () => {
      const r = await git.push({ ...target(), branch: branchName('minigit-prueba-sin-commit'), commit: commitSha('f'.repeat(40)) });
      for (const secret of registry.secrets()) assert.ok(!r.detail.includes(secret));
    });
  });
}
