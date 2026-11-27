import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Mirror } from '../../src/domain/mirror.ts';
import { platformId } from '../../src/domain/platform.ts';
import { branchName, commitSha, mirrorName, plainText, remoteUrl, repositoryKey } from '../../src/domain/values.ts';

const isValidation = (e: unknown) => (e as { kind?: string }).kind === 'validation';

describe('valores del dominio', () => {
  it('acepta nombres de espejo válidos y rechaza los peligrosos', () => {
    assert.equal(mirrorName(' Mi-Proyecto_1.0 '), 'mi-proyecto_1.0');
    for (const bad of ['', '../x', 'a/b', '-x', 'x.git', 'X.GIT', 'con espacio', 'a'.repeat(65), 'con', 'NUL', 'com1.algo', 'acaba.']) {
      assert.throws(() => mirrorName(bad), isValidation, bad);
    }
  });

  it('reconoce el mismo repositorio escrito de formas distintas', () => {
    const same = ['https://GitHub.com/U/R.git', 'https://github.com/u/r', 'https://github.com/u/r/', 'git@github.com:u/r.git', 'ssh://git@github.com/u/r.git'];
    assert.deepEqual(new Set(same.map(repositoryKey)).size, 1);
    assert.notEqual(repositoryKey('https://github.com/u/r.git'), repositoryKey('https://gitlab.com/u/r.git'));
    assert.notEqual(repositoryKey('https://github.com/u/r.git'), repositoryKey('https://github.com/u/r2.git'));
  });

  it('acepta nombres de hasta 64 caracteres', () => {
    assert.equal(mirrorName('a'.repeat(64)), 'a'.repeat(64));
  });

  it('convierte texto externo en texto plano acotado', () => {
    assert.equal(plainText('a\u001b[1;31mb\u001b[0m'), 'ab');
    assert.equal(plainText('x\u001b]0;título\u0007y\u001b]8;;http://e\u001b\\z'), 'xyz');
    assert.equal(plainText('uno\r\ndos\rtres\u0007\u009b'), 'uno\ndos\ntres');
    assert.equal(plainText('ñandú ✓'), 'ñandú ✓');
    assert.equal(plainText('x'.repeat(10), 4), 'xxxx…');
  });

  it('valida nombres de rama como git', () => {
    for (const ok of ['main', 'feature/login', 'fix-1.2', 'release/2026.01']) assert.equal(branchName(ok), ok);
    for (const bad of ['main\u202Egnp.exe', 'r\u2067x', 'r\u009B2J', 'ma\u200Bin', 'a\u2028b', 'x\uFEFF']) {
      assert.throws(() => branchName(bad), isValidation, JSON.stringify(bad));
    }
    assert.equal(branchName('función/ñandú-✓'), 'función/ñandú-✓', 'el Unicode normal sí');
    for (const bad of ['', '-x', 'a..b', 'a b', 'a~1', 'a:b', 'x.lock', '.oculta', 'a/.b', 'a//b', 'a/', 'a@{1}', '@']) {
      assert.throws(() => branchName(bad), isValidation, bad);
    }
  });

  it('exige hashes completos y no acepta el hash vacío', () => {
    assert.equal(commitSha('A'.repeat(40)), 'a'.repeat(40));
    assert.equal(commitSha('f'.repeat(64)), 'f'.repeat(64));
    for (const bad of ['abc1234', '0'.repeat(40), 'g'.repeat(40)]) assert.throws(() => commitSha(bad), isValidation, bad);
  });

  it('rechaza remotos con credenciales o que parezcan opciones de git', () => {
    assert.equal(remoteUrl('https://github.com/u/r.git'), 'https://github.com/u/r.git');
    assert.equal(remoteUrl('git@gitlab.com:u/r.git'), 'git@gitlab.com:u/r.git');
    assert.throws(() => remoteUrl('https://github.com/u/r\u202E.git'), isValidation);
    for (const bad of ['', '--upload-pack=x', 'https://u:token@github.com/u/r.git', 'https://x.com/a	b']) {
      assert.throws(() => remoteUrl(bad), isValidation, bad);
    }
  });

  it('un espejo necesita al menos dos plataformas distintas con remotos distintos', () => {
    const make = (targets: { platform: string; remote: string }[]) => () =>
      Mirror.create({ name: 'r', targets, createdAt: new Date() });
    const a = { platform: 'uno', remote: 'https://a.example/r.git' };
    const b = { platform: 'dos', remote: 'https://b.example/r.git' };
    assert.throws(make([a]), isValidation);
    assert.throws(make([a, { ...b, platform: 'uno' }]), isValidation);
    assert.throws(make([a, { ...b, remote: a.remote }]), isValidation);
    assert.throws(make([a, { ...b, platform: 'No Válido' }]), isValidation);
    const m = make([a, b, { platform: 'tres', remote: 'https://c.example/r.git' }])();
    assert.deepEqual(m.platforms, ['uno', 'dos', 'tres']);
    assert.equal(m.remoteFor(platformId('dos')), b.remote);
    assert.deepEqual(Mirror.restore(m.toSnapshot()).toSnapshot(), m.toSnapshot());
  });
});
