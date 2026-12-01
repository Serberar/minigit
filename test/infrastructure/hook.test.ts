import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { mirrorName } from '../../src/domain/values.ts';
import { BareRepositoryProvisioner } from '../../src/infrastructure/out/git/bare-repository-provisioner.ts';
import { runGit } from '../../src/infrastructure/out/git/run-git.ts';

// El hook tiene que funcionar aunque la carpeta de datos tenga comillas, $, espacios o acentos.
describe('hook post-receive', () => {
  let tmp: string;
  let server: Server;
  const received: { auth: string | undefined; body: string }[] = [];

  before(async () => {
    tmp = await mkdtemp(path.join(tmpdir(), "minigit hook O'Brien $HOME ñ "));
    await writeFile(path.join(tmp, 'gitconfig'), '[user]\n\tname = x\n\temail = x@x\n');
    Object.assign(process.env, { GIT_CONFIG_GLOBAL: path.join(tmp, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1' });
    server = createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        received.push({ auth: req.headers.authorization, body });
        res.end('Minigit: recibido\n');
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  });

  after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await rm(tmp, { recursive: true, force: true });
  });

  it('avisa al servidor con el token del hook y muestra la respuesta en el push', async () => {
    const secrets = path.join(tmp, 'secrets');
    await mkdir(secrets);
    const headerFile = path.join(secrets, 'hook-header');
    await writeFile(headerFile, 'Authorization: Bearer token-del-hook\n');
    const { port } = server.address() as AddressInfo;
    const repos = new BareRepositoryProvisioner({
      reposDir: path.join(tmp, 'repos'),
      serverUrl: `http://127.0.0.1:${port}`,
      hookHeaderFile: headerFile,
    });
    await repos.provision(mirrorName('demo'));

    const work = path.join(tmp, 'trabajo');
    await runGit(['init', '-q', '--initial-branch=main', work]);
    await writeFile(path.join(work, 'a.txt'), 'a');
    await runGit(['add', '.'], { cwd: work });
    await runGit(['commit', '-q', '-m', 'a'], { cwd: work });
    const sha = (await runGit(['rev-parse', 'HEAD'], { cwd: work })).stdout.trim();
    const push = await runGit(['push', repos.pushUrl(mirrorName('demo')), 'main'], { cwd: work });

    assert.equal(push.code, 0, push.stderr);
    assert.match(push.stderr, /Minigit: recibido/);
    assert.equal(received.length, 1);
    assert.equal(received[0]?.auth, 'Bearer token-del-hook');
    assert.match(received[0]?.body ?? '', new RegExp(`${sha} refs/heads/main`));
    assert.equal(await repos.hasCommit(mirrorName('demo'), sha as never), true);
    assert.equal(await repos.hasCommit(mirrorName('demo'), 'f'.repeat(40) as never), false);

    // Ocupado (por ejemplo, durante una migración), rechaza los push con el motivo.
    await repos.setBusy(mirrorName('demo'), 'migración en curso');
    await writeFile(path.join(work, 'b.txt'), 'b');
    await runGit(['add', '.'], { cwd: work });
    await runGit(['commit', '-q', '-m', 'b'], { cwd: work });
    const refused = await runGit(['push', repos.pushUrl(mirrorName('demo')), 'main'], { cwd: work });
    assert.notEqual(refused.code, 0);
    assert.match(refused.stderr, /Minigit: migración en curso/);
    assert.equal(received.length, 1, 'el aviso no llega');
    await repos.setBusy(mirrorName('demo'), null);
    const accepted = await runGit(['push', repos.pushUrl(mirrorName('demo')), 'main'], { cwd: work });
    assert.equal(accepted.code, 0, accepted.stderr);
    assert.equal(received.length, 2);
    received.length = 1;

    // Archivado: rechaza los push diciendo cómo desarchivarlo; desarchivado, los vuelve a admitir.
    await repos.setArchived(mirrorName('demo'), true);
    await writeFile(path.join(work, 'c.txt'), 'c');
    await runGit(['add', '.'], { cwd: work });
    await runGit(['commit', '-q', '-m', 'c'], { cwd: work });
    const archived = await runGit(['push', repos.pushUrl(mirrorName('demo')), 'main'], { cwd: work });
    assert.notEqual(archived.code, 0);
    assert.match(archived.stderr, /archivado.*Desarchívalo/);
    assert.equal(received.length, 1, 'el aviso no llega');
    await repos.setArchived(mirrorName('demo'), false);
    const back = await runGit(['push', repos.pushUrl(mirrorName('demo')), 'main'], { cwd: work });
    assert.equal(back.code, 0, back.stderr);
    received.length = 1;

    // Con GIT_DIR heredado apuntando a otro repositorio, Minigit sigue trabajando en el suyo.
    const other = path.join(tmp, 'otro.git');
    await runGit(['init', '-q', '--bare', other]);
    process.env['GIT_DIR'] = other;
    try {
      await repos.provision(mirrorName('otro-espejo'));
      assert.equal((await runGit(['config', '--file', path.join(other, 'config'), '--get', 'core.hookspath'])).stdout.trim(), '');
    } finally {
      delete process.env['GIT_DIR'];
    }

    // Las ramas se leen igual estén sueltas o empaquetadas (git pack-refs), con nombres Unicode incluidos.
    const repoDir = repos.pushUrl(mirrorName('demo'));
    await runGit(['update-ref', 'refs/heads/función/ñ', sha], { cwd: repoDir });
    const loose = await repos.listBranches(mirrorName('demo'));
    await runGit(['pack-refs', '--all'], { cwd: repoDir });
    const packed = await repos.listBranches(mirrorName('demo'));
    assert.deepEqual(packed, loose);
    assert.deepEqual(loose.map((b) => b.branch).sort(), ['función/ñ', 'main']);
    assert.equal(await repos.branchHead(mirrorName('demo'), 'función/ñ' as never), sha);
    await runGit(['update-ref', '-d', 'refs/heads/función/ñ'], { cwd: repoDir });

    // Vaciar el repositorio lo deja como recién creado, con su hook.
    await repos.reset(mirrorName('demo'));
    assert.deepEqual(await repos.listBranches(mirrorName('demo')), []);
    const again = await runGit(['push', repos.pushUrl(mirrorName('demo')), 'main'], { cwd: work });
    assert.equal(again.code, 0, again.stderr);
    assert.equal(received.length, 2);
  });
});
