import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { GitLocalIdentity } from '../../src/infrastructure/out/git/local-identity.ts';
import { runGit } from '../../src/infrastructure/out/git/run-git.ts';

const hasKeygen = (() => {
  try {
    execFileSync('ssh-keygen', ['-?'], { stdio: 'ignore' });
    return true;
  } catch (error) {
    // Sale con error al pedir la ayuda, pero existe.
    return (error as { code?: string }).code !== 'ENOENT';
  }
})();

// Identidades y claves con git y ssh-keygen de verdad, siempre en carpetas temporales (nunca la del usuario).
describe('identidad de git y claves SSH en este equipo', () => {
  let tmp: string;
  let home: string;
  let gitConfig: string;
  let store: GitLocalIdentity;
  const git = async (cwd: string, ...a: string[]) => {
    const r = await runGit(a, { cwd, env: { GIT_CONFIG_GLOBAL: gitConfig } });
    assert.equal(r.code, 0, `git ${a.join(' ')}: ${r.stderr}`);
    return r.stdout.trim();
  };

  before(async () => {
    tmp = await mkdtemp(path.join(tmpdir(), 'minigit identidad '));
    home = path.join(tmp, 'casa de ana');
    gitConfig = path.join(tmp, 'gitconfig');
    await mkdir(home);
    await writeFile(gitConfig, '[user]\n\tname = Ana\n\temail = ana@example.invalid\n[core]\n\tautocrlf = false\n');
    store = new GitLocalIdentity({ home, gitConfig });
  });

  after(() => rm(tmp, { recursive: true, force: true }));

  it('lee y cambia la identidad global sin tocar el resto de la configuración', async () => {
    assert.deepEqual(await store.globalIdentity(), { name: 'Ana', email: 'ana@example.invalid' });
    await store.setGlobalIdentity({ name: 'Ana García', email: 'ana@casa.example' });
    assert.deepEqual(await store.globalIdentity(), { name: 'Ana García', email: 'ana@casa.example' });
    assert.match(await readFile(gitConfig, 'utf8'), /autocrlf = false/);
  });

  it('una carpeta (con espacios) tiene su identidad; los proyectos de dentro la usan; se puede quitar', async () => {
    const work = path.join(tmp, 'mi trabajo');
    const project = path.join(work, 'web');
    await mkdir(work);
    await git(tmp, 'init', '-q', project);
    await store.setFolderIdentity(work, { name: 'Ana (empresa)', email: 'ana@empresa.example' });
    const rules = await store.folderIdentities();
    assert.equal(rules.length, 1);
    assert.equal(rules[0]!.folder, (await realpath(work)).replace(/\\/g, '/'));
    assert.equal(await git(project, 'config', 'user.email'), 'ana@empresa.example');
    // Cambiarla no duplica la regla.
    await store.setFolderIdentity(work, { name: 'Ana', email: 'ana@nueva.example' });
    assert.equal((await store.folderIdentities()).length, 1);
    assert.equal(await git(project, 'config', 'user.email'), 'ana@nueva.example');
    await assert.rejects(store.setFolderIdentity(path.join(tmp, 'no existe'), { name: 'x', email: 'x@y' }), /No existe/);
    await store.removeFolderIdentity(work);
    assert.deepEqual(await store.folderIdentities(), []);
    assert.equal(await git(project, 'config', 'user.email'), 'ana@casa.example');
    await assert.rejects(store.removeFolderIdentity(work), /No hay una identidad/);
  });

  it('un proyecto puede tener la suya y volver a heredar', async () => {
    const project = path.join(tmp, 'propio');
    await git(tmp, 'init', '-q', project);
    assert.deepEqual(await store.projectIdentity(project), { name: '', email: '' });
    await store.setProjectIdentity(project, { name: '', email: 'otra@example.invalid' });
    assert.deepEqual(await store.projectIdentity(project), { name: '', email: 'otra@example.invalid' });
    assert.equal(await git(project, 'config', 'user.name'), 'Ana García', 'el nombre sigue heredado');
    await store.setProjectIdentity(project, { name: '', email: '' });
    assert.equal(await git(project, 'config', 'user.email'), 'ana@casa.example');
  });

  it('crea una clave con su alias en un bloque propio de ~/.ssh/config, sin tocar lo demás', { skip: !hasKeygen && 'sin ssh-keygen' }, async () => {
    const ssh = path.join(home, '.ssh');
    await mkdir(ssh);
    await writeFile(path.join(ssh, 'config'), 'Host mio\n  HostName mio.example\n');
    const key = await store.createSshKey('trabajo', 'gitlab.empresa.example:2222', 'ana@empresa.example');
    assert.equal(key.host, 'gitlab.empresa.example:2222');
    assert.match(key.publicKey ?? '', /^ssh-ed25519 \S+ ana@empresa\.example$/);
    assert.ok(existsSync(key.keyFile));
    const config = await readFile(path.join(ssh, 'config'), 'utf8');
    assert.match(config, /# >>> minigit >>>[\s\S]*Host trabajo\n  HostName gitlab\.empresa\.example\n  Port 2222\n  User git\n  IdentityFile "[^"]+"\n  IdentitiesOnly yes\n# <<< minigit <<<\nHost mio\n/);
    assert.ok(existsSync(path.join(ssh, 'config.minigit.bak')), 'copia de lo que había');
    await store.createSshKey('personal', 'github.com', 'ana@casa.example');
    assert.deepEqual((await store.sshKeys()).map((k) => k.alias), ['trabajo', 'personal']);
    await assert.rejects(store.createSshKey('mio', 'x.example', 'a@b'), /Ya hay un alias/, 'un Host que no es de Minigit');
    await assert.rejects(store.createSshKey('trabajo', 'x.example', 'a@b'), /Ya hay un alias/);
    // Probar contra un servidor que no responde: falla con el motivo, sin quedarse colgado.
    const test = await store.testSshKey('trabajo');
    assert.equal(test.ok, false);
    assert.ok(test.message.length > 0);
    await store.removeSshKey('trabajo');
    await store.removeSshKey('personal');
    assert.equal(await readFile(path.join(ssh, 'config'), 'utf8'), 'Host mio\n  HostName mio.example\n', 'sin bloque, el archivo queda como estaba');
    assert.ok(existsSync(key.keyFile), 'los archivos de la clave se quedan');
    await assert.rejects(store.removeSshKey('trabajo'), /No hay una clave/);
  });
});
