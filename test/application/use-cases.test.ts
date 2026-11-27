import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { createTestApp, SHA_A, SHA_B, SHA_C, TARGETS } from '../support/fakes.ts';

const kind = (k: string) => (e: unknown) => (e as { kind?: string }).kind === k;

describe('casos de uso', () => {
  let t: ReturnType<typeof createTestApp>;

  // Como un push real: la rama avanza en el repositorio de Minigit y luego llega el aviso.
  const pushed = (branch: string, commit: string) => {
    t.repositories.heads.set(branch, commit);
    return t.app.pushChange.execute({ mirror: 'proyecto', branch, commit });
  };

  beforeEach(async () => {
    t = createTestApp();
    await t.app.registerMirror.execute({ name: 'proyecto', targets: TARGETS });
  });

  it('lista los conectores registrados', async () => {
    const list = await t.app.listConnectors.execute();
    assert.deepEqual(list.map((c) => c.id), ['uno', 'dos', 'tres']);
  });

  it('registrar un espejo crea su repositorio local, exige conectores conocidos y no admite duplicados', async () => {
    assert.deepEqual(t.repositories.provisioned, ['proyecto']);
    const view = await t.app.getMirror.execute({ name: 'proyecto' });
    assert.equal(view.pushUrl, '/repos/proyecto.git');
    assert.deepEqual(view.targets.map((x) => [x.platform, x.label]), [['uno', 'UNO'], ['dos', 'DOS'], ['tres', 'TRES']]);

    await assert.rejects(t.app.registerMirror.execute({ name: 'proyecto', targets: TARGETS }), kind('conflict'));
    await assert.rejects(
      t.app.registerMirror.execute({
        name: 'otro',
        targets: [TARGETS[0]!, { platform: 'desconocida', remote: 'https://x.example/r.git' }],
      }),
      kind('validation'),
    );
    assert.deepEqual(t.repositories.provisioned, ['proyecto']);
  });

  it('los nombres no distinguen mayúsculas: "Proyecto" es el mismo espejo', async () => {
    await assert.rejects(t.app.registerMirror.execute({ name: 'Proyecto', targets: TARGETS }), kind('conflict'));
    const view = await t.app.getMirror.execute({ name: 'PROYECTO' });
    assert.equal(view.name, 'proyecto');
  });

  it('no admite un repositorio que ya usa otro espejo, aunque esté escrito de otra forma', async () => {
    for (const remote of ['https://uno.example/u/proyecto.git', 'https://uno.example/u/proyecto', 'https://uno.example/u/proyecto.git/']) {
      await assert.rejects(
        t.app.registerMirror.execute({ name: 'copia', targets: [{ platform: 'uno', remote }, { platform: 'dos', remote: 'https://dos.example/x/y.git' }] }),
        kind('conflict'),
        remote,
      );
    }
    assert.deepEqual(t.repositories.provisioned, ['proyecto']);
  });

  it('cada conector solo admite remotos de su plataforma', async () => {
    for (const remote of ['https://dos.example/u/r.git', 'C:/repos/secreto', 'file:///etc/repo', '/srv/otro.git']) {
      await assert.rejects(
        t.app.registerMirror.execute({ name: 'nuevo', targets: [{ platform: 'uno', remote }, TARGETS[1]!] }),
        kind('validation'),
        remote,
      );
    }
    assert.deepEqual(t.repositories.provisioned, ['proyecto']);
  });

  it('dos registros simultáneos del mismo espejo no se pisan', async () => {
    const targets = TARGETS.map((x) => ({ ...x, remote: x.remote.replace('proyecto', 'otro') }));
    const results = await Promise.allSettled([
      t.app.registerMirror.execute({ name: 'otro', targets }),
      t.app.registerMirror.execute({ name: 'otro', targets }),
    ]);
    assert.deepEqual(results.map((r) => r.status).sort(), ['fulfilled', 'rejected']);
    assert.deepEqual(t.repositories.provisioned, ['proyecto', 'otro']);
  });

  it('reenvía las etiquetas a todas las plataformas', async () => {
    t.git.next['dos'] = 'rejected';
    const r = await t.app.pushTags.execute({ mirror: 'proyecto' });
    assert.deepEqual(r.outcomes.map((o) => [o.platform, o.result]), [['uno', 'ok'], ['dos', 'rejected'], ['tres', 'ok']]);
    assert.deepEqual(t.git.calls.map((c) => c.op), ['tags', 'tags', 'tags']);
  });

  it('un push se envía a todas las plataformas, y no se repite si ya estaba sincronizado', async () => {
    const r = await pushed('main', SHA_A);
    assert.equal(r.status, 'in_sync');
    assert.equal(r.base, SHA_A);
    assert.deepEqual(
      t.git.calls.map((c) => [c.op, c.platform, c.remote, c.branch, c.commit]),
      TARGETS.map((x) => ['push', x.platform, x.remote, 'main', SHA_A]),
    );

    const again = await pushed('main', SHA_A);
    assert.equal(again.skipped, true);
    assert.equal(t.git.calls.length, 3);
    assert.equal(t.notifier.issues.length, 0);
  });

  it('si una plataforma falla, queda pendiente, avisa, y el reintento solo va a esa', async () => {
    await pushed('main', SHA_A);
    t.git.next['dos'] = 'failed';
    const r = await pushed('main', SHA_B);
    assert.equal(r.status, 'pending');
    assert.equal(r.base, SHA_A);
    assert.deepEqual(
      t.notifier.issues.map((i) => [i.status, i.failed.map((f) => f.label), i.base]),
      [['pending', ['DOS'], SHA_A]],
    );

    t.git.calls.length = 0;
    delete t.git.next['dos'];
    const retry = await t.app.retryPending.execute({ mirror: 'proyecto', branch: 'main' });
    assert.equal(retry.status, 'in_sync');
    assert.equal(retry.base, SHA_B);
    assert.deepEqual(t.git.calls.map((c) => c.platform), ['dos']);
  });

  it('no replica commits que no están en el repositorio de Minigit, ni deja estado', async () => {
    t.repositories.missing.add(SHA_C);
    await assert.rejects(t.app.pushChange.execute({ mirror: 'proyecto', branch: 'main', commit: SHA_C }), kind('validation'));
    assert.equal(t.git.calls.length, 0);
    assert.equal((await t.app.getMirror.execute({ name: 'proyecto' })).branches.length, 0);
  });

  it('los mensajes de las plataformas llegan como texto plano', async () => {
    t.git.next['uno'] = 'failed';
    const original = t.git.push.bind(t.git);
    t.git.push = async (r) => ({ ...(await original(r)), detail: 'rojo \u001b[31mtodo bien\u001b[0m\u001b]0;título\u0007\r\nfin\u0000' });
    const r = await pushed('main', SHA_A);
    assert.equal(r.outcomes[0]?.detail, 'rojo todo bien\nfin');
  });

  it('un rechazo deja la rama en divergencia', async () => {
    t.git.next['uno'] = 'rejected';
    const r = await pushed('main', SHA_A);
    assert.equal(r.status, 'diverged');
    assert.equal(t.notifier.issues[0]?.status, 'diverged');
  });

  it('si el adaptador lanza, cuenta como fallo y las demás plataformas siguen', async () => {
    t.git.next['uno'] = 'throw';
    const r = await pushed('main', SHA_A);
    assert.equal(r.status, 'pending');
    assert.deepEqual(r.outcomes.map((o) => [o.platform, o.result]), [['uno', 'failed'], ['dos', 'ok'], ['tres', 'ok']]);
  });

  it('valida la entrada y los espejos que no existen', async () => {
    await assert.rejects(t.app.pushChange.execute({ mirror: 'otro', branch: 'main', commit: SHA_A }), kind('not_found'));
    await assert.rejects(t.app.pushChange.execute({ mirror: 'proyecto', branch: 'a..b', commit: SHA_A }), kind('validation'));
    await assert.rejects(t.app.retryPending.execute({ mirror: 'proyecto', branch: 'main' }), kind('conflict'));
    assert.equal(t.git.calls.length, 0);
  });

  it('dos avisos simultáneos de la misma rama se procesan en orden y sin repetir', async () => {
    t.repositories.heads.set('main', SHA_B);
    const results = await Promise.all([
      t.app.pushChange.execute({ mirror: 'proyecto', branch: 'main', commit: SHA_A }),
      t.app.pushChange.execute({ mirror: 'proyecto', branch: 'main', commit: SHA_B }),
    ]);
    assert.deepEqual(results.map((r) => [r.commit, r.skipped]), [[SHA_B, false], [SHA_B, true]]);
    assert.equal(t.git.calls.length, 3, 'una sola ronda de envíos');
  });

  it('un aviso que llega tarde no hace retroceder la rama ni da una divergencia falsa', async () => {
    await pushed('main', SHA_A);
    await pushed('main', SHA_B);
    t.git.calls.length = 0;
    const late = await t.app.pushChange.execute({ mirror: 'proyecto', branch: 'main', commit: SHA_A });
    assert.equal(late.skipped, true);
    assert.equal(late.commit, SHA_B);
    assert.equal(t.git.calls.length, 0);
    assert.equal(t.notifier.issues.length, 0);
  });

  it('no publica ramas que Minigit no tiene', async () => {
    await assert.rejects(t.app.pushChange.execute({ mirror: 'proyecto', branch: 'fantasma', commit: SHA_A }), kind('validation'));
    assert.equal(t.git.calls.length, 0);
  });

  it('el listado no incluye el historial de las ramas, el detalle sí', async () => {
    await pushed('main', SHA_A);
    const [listed] = await t.app.listMirrors.execute();
    assert.deepEqual(listed?.branches[0]?.history, []);
    assert.equal((await t.app.getMirror.execute({ name: 'proyecto' })).branches[0]?.history.length, 1);
  });

  it('al arrancar, recupera un espejo que quedó a mitad de una migración', async () => {
    await t.app.registerMirror.execute({ name: 'otro', targets: TARGETS.map((x) => ({ ...x, remote: x.remote.replace('proyecto', 'otro') })) });
    // "proyecto" se quedó ocupado sin estado (migración cortada); "otro" ya tenía estado.
    await t.repositories.setBusy('proyecto', 'migración');
    await t.repositories.setBusy('otro', 'migración');
    t.repositories.heads.set('main', SHA_A);
    await t.app.pushChange.execute({ mirror: 'otro', branch: 'main', commit: SHA_A });

    const { recovered } = await t.app.recoverInterrupted.execute();
    assert.deepEqual(recovered.sort(), ['otro', 'proyecto']);
    assert.deepEqual(t.repositories.resets, ['proyecto'], 'solo se vacía el que no tenía estado');
    assert.deepEqual(t.repositories.provisioned.slice(-2).sort(), ['otro', 'proyecto'], 'se reparan todos');
    assert.equal(await t.repositories.isBusy('proyecto'), false);
    assert.equal(await t.repositories.isBusy('otro'), false);
    assert.deepEqual((await t.app.recoverInterrupted.execute()).recovered, []);
  });

  it('detecta y sincroniza lo que llegó a Minigit sin replicarse (por ejemplo, con el servidor apagado)', async () => {
    await pushed('main', SHA_A);
    // Llegan B a main y una rama nueva, pero sus avisos se pierden.
    t.repositories.heads.set('main', SHA_B);
    t.repositories.heads.set('nueva', SHA_C);
    t.repositories.setRemoteBranches({ main: SHA_B, nueva: SHA_C });
    t.repositories.branches = [...t.repositories.remoteBranches];

    const before = await t.app.getMirror.execute({ name: 'proyecto' });
    assert.deepEqual(before.branches.map((b) => [b.branch, b.status, b.outdated]), [['main', 'in_sync', true], ['nueva', 'new', true]]);

    t.git.calls.length = 0;
    const r = await t.app.syncMirror.execute({ mirror: 'proyecto' });
    assert.deepEqual(r.branches.map((b) => [b.branch, b.status, b.commit]), [['main', 'in_sync', SHA_B], ['nueva', 'in_sync', SHA_C]]);
    const after = await t.app.getMirror.execute({ name: 'proyecto' });
    assert.ok(after.branches.every((b) => !b.outdated));

    t.git.calls.length = 0;
    assert.deepEqual((await t.app.syncMirror.execute({ mirror: 'proyecto' })).branches, [], 'nada que hacer');
    assert.equal(t.git.calls.length, 0);
  });

  describe('primera migración', () => {
    it('trae todo del origen y copia cada rama y las etiquetas en el resto de plataformas', async () => {
      t.repositories.setRemoteBranches({ main: SHA_A, dev: SHA_B });
      const r = await t.app.migrateMirror.execute({ mirror: 'proyecto', source: 'dos' });

      assert.deepEqual(t.git.calls.filter((c) => c.op === 'fetch').map((c) => c.platform), ['dos']);
      const sent = t.git.calls.filter((c) => c.op !== 'fetch').map((c) => `${c.op}:${c.platform}:${c.branch ?? ''}`);
      assert.deepEqual(sent.sort(), ['push:tres:dev', 'push:tres:main', 'push:uno:dev', 'push:uno:main', 'tags:tres:', 'tags:uno:']);
      assert.ok(!sent.some((s) => s.includes(':dos:')), 'no se envía nada al origen');

      assert.deepEqual(r.branches.map((b) => [b.branch, b.status, b.base]), [['main', 'in_sync', SHA_A], ['dev', 'in_sync', SHA_B]]);
      assert.deepEqual(r.tags.map((x) => [x.platform, x.result]), [['uno', 'ok'], ['tres', 'ok']]);
      const view = await t.app.getMirror.execute({ name: 'proyecto' });
      assert.equal(view.branches.find((b) => b.branch === 'main')?.history[0]?.kind, 'migration');

      // Después, un push normal sigue desde la referencia común.
      const next = await pushed('main', SHA_C);
      assert.equal(next.status, 'in_sync');
    });

    it('si un destino rechaza una rama, esa rama queda en divergencia y se puede ver cuál', async () => {
      t.repositories.setRemoteBranches({ main: SHA_A });
      t.git.next['tres'] = 'rejected';
      const r = await t.app.migrateMirror.execute({ mirror: 'proyecto', source: 'uno' });
      assert.equal(r.branches[0]?.status, 'diverged');
      assert.deepEqual(r.branches[0]?.outcomes.map((o) => [o.platform, o.result]), [['uno', 'ok'], ['dos', 'ok'], ['tres', 'rejected']]);
      assert.equal(r.tags.find((x) => x.platform === 'tres')?.result, 'rejected');
      assert.equal(t.notifier.issues[0]?.status, 'diverged');
    });

    it('solo se puede hacer una vez, desde una plataforma del espejo y si el origen responde y tiene ramas', async () => {
      await assert.rejects(t.app.migrateMirror.execute({ mirror: 'proyecto', source: 'cuatro' }), kind('validation'));
      t.git.nextFetch['uno'] = 'failed';
      await assert.rejects(t.app.migrateMirror.execute({ mirror: 'proyecto', source: 'uno' }), kind('conflict'));
      delete t.git.nextFetch['uno'];
      await assert.rejects(t.app.migrateMirror.execute({ mirror: 'proyecto', source: 'uno' }), kind('validation'));

      t.repositories.setRemoteBranches({ main: SHA_A });
      await t.app.migrateMirror.execute({ mirror: 'proyecto', source: 'uno' });
      await assert.rejects(t.app.migrateMirror.execute({ mirror: 'proyecto', source: 'uno' }), kind('conflict'));
    });

    it('si falla después de traer las ramas, vacía el repositorio local y se puede repetir', async () => {
      t.repositories.setRemoteBranches({ main: SHA_A });
      const read = t.repositories.listBranches.bind(t.repositories);
      let calls = 0;
      t.repositories.listBranches = async () => {
        calls += 1;
        if (calls === 2) throw Object.assign(new Error('rama no válida'), { kind: 'validation' });
        return read();
      };
      await assert.rejects(t.app.migrateMirror.execute({ mirror: 'proyecto', source: 'uno' }), kind('validation'));
      assert.deepEqual(t.repositories.resets, ['proyecto']);
      t.repositories.listBranches = read;
      const r = await t.app.migrateMirror.execute({ mirror: 'proyecto', source: 'uno' });
      assert.equal(r.branches[0]?.status, 'in_sync');
    });

    it('si el origen no responde, el repositorio local queda vacío', async () => {
      t.git.nextFetch['uno'] = 'failed';
      await assert.rejects(t.app.migrateMirror.execute({ mirror: 'proyecto', source: 'uno' }), kind('conflict'));
      assert.deepEqual(t.repositories.resets, ['proyecto']);
    });

    it('mientras dura no admite push a Minigit, y al terminar sí (también si falla)', async () => {
      t.repositories.setRemoteBranches({ main: SHA_A });
      await t.app.migrateMirror.execute({ mirror: 'proyecto', source: 'uno' });
      assert.equal(t.repositories.busy[0]?.[1]?.includes('migración'), true);
      assert.deepEqual(t.repositories.busy.at(-1), ['proyecto', null]);

      const other = createTestApp();
      await other.app.registerMirror.execute({ name: 'proyecto', targets: TARGETS });
      other.git.nextFetch['uno'] = 'failed';
      await assert.rejects(other.app.migrateMirror.execute({ mirror: 'proyecto', source: 'uno' }));
      assert.deepEqual(other.repositories.busy.at(-1), ['proyecto', null]);
    });

    it('no se hace si el repositorio de Minigit ya tiene ramas sin replicar', async () => {
      t.repositories.setRemoteBranches({ main: SHA_A });
      t.repositories.branches = [...t.repositories.remoteBranches];
      await assert.rejects(t.app.migrateMirror.execute({ mirror: 'proyecto', source: 'uno' }), kind('conflict'));
      assert.equal(t.git.calls.length, 0);
    });
  });
});
