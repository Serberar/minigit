import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import type { Reconcile, ReconcileReport } from '../../src/application/ports/in/minigit.ts';
import { ReconcileScheduler } from '../../src/infrastructure/in/scheduler/reconcile-scheduler.ts';
import { RETRY_DELAYS_MS } from '../../src/domain/sync-record.ts';
import { createTestApp, SHA_A, SHA_B, SHA_C, TARGETS } from '../support/fakes.ts';

const SHA_D = 'd'.repeat(40);
const MINUTE = 60 * 1000;

// Puesta al día periódica: reintentos con espera creciente, lo que no se replicó y consulta de las plataformas.
describe('puesta al día periódica', () => {
  let t: ReturnType<typeof createTestApp>;
  const reconcile = (pollPlatforms = false) => t.app.reconcile.execute({ pollPlatforms });
  const status = async (branch = 'main') =>
    (await t.app.getMirror.execute({ name: 'proyecto' })).branches.find((b) => b.branch === branch);
  const advance = (ms: number) => {
    t.clock.current = new Date(t.clock.current.getTime() + ms);
  };

  // Minigit y las tres plataformas en A, sincronizado.
  beforeEach(async () => {
    t = createTestApp();
    await t.app.registerMirror.execute({ name: 'proyecto', targets: TARGETS });
    t.repositories.heads.set('main', SHA_A);
    await t.app.pushChange.execute({ mirror: 'proyecto', branch: 'main', commit: SHA_A });
    for (const p of ['uno', 'dos', 'tres']) t.git.platformHeads.set(`${p}/main`, SHA_A);
    t.git.calls.length = 0;
  });

  it('sin nada pendiente ni cambios, no hace nada', async () => {
    const r = await reconcile(true);
    assert.deepEqual(r, { retried: 0, synced: 0, pulled: 0, errors: [] });
    assert.equal(t.git.calls.length, 0);
  });

  it('una vuelta pedida mientras otra está en marcha espera a esa en lugar de empezar otra', async () => {
    const [a, b] = await Promise.all([reconcile(true), reconcile(false)]);
    assert.equal(a, b, 'el mismo informe');
    assert.equal(t.app.reconcile.lastRun()!.pollPlatforms, true);
  });

  it('reintenta un pendiente solo cuando le toca, con espera creciente', async () => {
    t.repositories.parents.set(SHA_B, SHA_A);
    t.repositories.heads.set('main', SHA_B);
    t.git.next['dos'] = 'failed';
    await t.app.pushChange.execute({ mirror: 'proyecto', branch: 'main', commit: SHA_B });
    assert.equal((await status())?.status, 'pending');
    t.git.calls.length = 0;

    // Antes del primer plazo (1 minuto) no se reintenta.
    advance(MINUTE - 1000);
    assert.equal((await reconcile()).retried, 0);
    assert.equal(t.git.calls.length, 0);

    // Al minuto se reintenta solo la plataforma que falló; sigue fallando.
    advance(1000);
    assert.equal((await reconcile()).retried, 1);
    assert.deepEqual(t.git.calls.map((c) => `${c.op}:${c.platform}`), ['push:dos']);

    // El segundo plazo es de 2 minutos desde el último intento.
    t.git.calls.length = 0;
    advance(MINUTE);
    assert.equal((await reconcile()).retried, 0);
    t.git.next['dos'] = 'ok';
    advance(MINUTE);
    assert.equal((await reconcile()).retried, 1);
    const b = await status();
    assert.equal(b?.status, 'in_sync');
    assert.equal(b?.base, SHA_B);

    // Ya sincronizado: nada más que reintentar.
    t.git.calls.length = 0;
    advance(60 * MINUTE);
    assert.equal((await reconcile()).retried, 0);
    assert.equal(t.git.calls.length, 0);
  });

  it('una divergencia no se reintenta sola', async () => {
    t.repositories.parents.set(SHA_B, SHA_A);
    t.repositories.heads.set('main', SHA_B);
    t.git.next['uno'] = 'rejected';
    await t.app.pushChange.execute({ mirror: 'proyecto', branch: 'main', commit: SHA_B });
    assert.equal((await status())?.status, 'diverged');
    t.git.calls.length = 0;
    advance(24 * 60 * MINUTE);
    const r = await reconcile(true);
    assert.equal(r.retried, 0);
    assert.ok(t.git.calls.every((c) => c.op !== 'push'), 'no se envía nada');
  });

  it('replica una rama que llegó a Minigit sin replicarse (servidor parado)', async () => {
    t.repositories.heads.set('nueva', SHA_C);
    t.repositories.branches = [
      { branch: 'main', commit: SHA_A },
      { branch: 'nueva', commit: SHA_C },
    ] as never;
    const r = await reconcile();
    assert.equal(r.synced, 1);
    assert.deepEqual(t.git.calls.map((c) => `${c.op}:${c.platform}:${c.branch}`), ['push:uno:nueva', 'push:dos:nueva', 'push:tres:nueva']);
  });

  it('lo que llegó sin replicarse se envía antes de consultar ninguna plataforma (no espera detrás de las consultas)', async () => {
    await t.app.registerMirror.execute({ name: 'zeta', targets: [{ platform: 'uno', remote: 'https://uno.example/u/zeta.git' }, { platform: 'dos', remote: 'https://dos.example/u/zeta.git' }] });
    t.repositories.heads.set('nueva', SHA_C);
    t.repositories.branches = [
      { branch: 'main', commit: SHA_A },
      { branch: 'nueva', commit: SHA_C },
    ] as never;
    await reconcile(true);
    const firstList = t.git.sequence.findIndex((x) => x.startsWith('list:'));
    const lastPush = t.git.sequence.map((x) => x.startsWith('push:')).lastIndexOf(true);
    assert.ok(firstList > lastPush, `orden: ${t.git.sequence.join(', ')}`);
  });

  it('consultando las plataformas, trae un avance hecho sin aviso y lo replica', async () => {
    t.repositories.parents.set(SHA_B, SHA_A);
    t.git.platformHeads.set('dos/main', SHA_B);
    const r = await reconcile(true);
    assert.equal(r.pulled, 1);
    assert.equal(t.repositories.heads.get('main'), SHA_B);
    const b = await status();
    assert.equal(b?.status, 'in_sync');
    assert.equal(b?.base, SHA_B);
  });

  it('sin consultar las plataformas, no ve lo que cambió en ellas', async () => {
    t.repositories.parents.set(SHA_B, SHA_A);
    t.git.platformHeads.set('dos/main', SHA_B);
    assert.equal((await reconcile(false)).pulled, 0);
    assert.equal(t.repositories.heads.get('main'), SHA_A);
  });

  it('una rama nueva creada en una plataforma llega a Minigit', async () => {
    t.git.platformHeads.set('tres/otra', SHA_D);
    const r = await reconcile(true);
    assert.equal(r.pulled, 1);
    assert.equal(t.repositories.heads.get('otra'), SHA_D);
  });

  it('una plataforma con otra historia queda como divergencia y no se vuelve a traer', async () => {
    t.repositories.parents.set(SHA_C, SHA_D);
    t.git.platformHeads.set('uno/main', SHA_C);
    t.git.next['uno'] = 'rejected';
    await reconcile(true);
    assert.equal(t.repositories.heads.get('main'), SHA_A, 'Minigit no adopta otra historia');
    assert.equal((await status())?.status, 'diverged');

    t.git.calls.length = 0;
    const r = await reconcile(true);
    assert.equal(r.pulled, 0);
    assert.ok(t.git.calls.every((c) => c.op !== 'fetch' && c.op !== 'push'));
  });

  it('una "divergencia" porque la plataforma iba por delante se resuelve sola al consultarla', async () => {
    // Minigit replica B mientras alguien hace push de C (hijo de B) directamente en uno: uno lo rechaza.
    t.repositories.parents.set(SHA_B, SHA_A);
    t.repositories.parents.set(SHA_C, SHA_B);
    t.repositories.heads.set('main', SHA_B);
    t.git.next['uno'] = 'rejected';
    await t.app.pushChange.execute({ mirror: 'proyecto', branch: 'main', commit: SHA_B });
    assert.equal((await status())?.status, 'diverged');
    t.git.next['uno'] = 'ok';
    t.git.platformHeads.set('uno/main', SHA_C);

    const r = await reconcile(true);
    assert.equal(r.pulled, 1);
    assert.equal(t.repositories.heads.get('main'), SHA_C, 'Minigit adopta el avance');
    const b = await status();
    assert.equal(b?.status, 'in_sync');
    assert.equal(b?.base, SHA_C);
  });

  it('ignora ramas con nombres que Minigit no puede replicar', async () => {
    t.git.platformHeads.set('uno/mal‮nombre', SHA_D);
    const r = await reconcile(true);
    assert.equal(r.pulled, 0);
    assert.deepEqual(r.errors, []);
  });

  it('si no puede consultar una plataforma, lo dice y sigue con las demás', async () => {
    t.git.nextFetch['uno'] = 'failed';
    t.repositories.parents.set(SHA_B, SHA_A);
    t.git.platformHeads.set('dos/main', SHA_B);
    const r = await reconcile(true);
    assert.equal(r.errors.length, 1);
    assert.match(r.errors[0]!, /uno/);
    assert.equal(r.pulled, 1);
  });

  it('un fallo en un espejo no impide los demás', async () => {
    await t.app.registerMirror.execute({ name: 'otro', targets: TARGETS.map((x) => ({ ...x, remote: x.remote.replace('proyecto', 'otro') })) });
    t.git.nextFetch['uno'] = 'throw';
    t.repositories.parents.set(SHA_B, SHA_A);
    t.git.platformHeads.set('dos/main', SHA_B);
    const r = await reconcile(true);
    assert.equal(r.errors.length, 2, 'un error por espejo');
    assert.ok(r.pulled >= 1, 'la plataforma que falla no impide consultar las demás');
    assert.ok(r.errors.some((e) => e.startsWith('proyecto')));
    assert.ok(r.errors.some((e) => e.startsWith('otro')));
  });
});

describe('espera entre reintentos', () => {
  it('crece y se queda en una hora', () => {
    assert.deepEqual(RETRY_DELAYS_MS.map((ms) => ms / MINUTE), [1, 2, 5, 15, 30, 60]);
  });
});

// El adaptador que lanza la puesta al día cada cierto tiempo.
describe('planificador de la puesta al día', () => {
  class FakeReconcile implements Reconcile {
    readonly calls: boolean[] = [];
    release: (() => void) | null = null;
    hold = false;
    fail = false;
    lastRun() {
      return null;
    }
    async execute(input: { pollPlatforms: boolean }): Promise<ReconcileReport> {
      this.calls.push(input.pollPlatforms);
      if (this.hold) await new Promise<void>((resolve) => (this.release = resolve));
      if (this.fail) throw new Error('falló');
      return { retried: 0, synced: 0, pulled: 0, errors: [] };
    }
  }

  it('consulta las plataformas la primera vez y luego solo cada pollEveryMs', async () => {
    const reconcile = new FakeReconcile();
    let now = 0;
    const s = new ReconcileScheduler({ reconcile, intervalMs: 1000, pollEveryMs: 10_000, now: () => now });
    await s.runOnce();
    now = 5000;
    await s.runOnce();
    now = 10_000;
    await s.runOnce();
    assert.deepEqual(reconcile.calls, [true, false, true]);
  });

  it('con pollEveryMs 0 nunca consulta las plataformas', async () => {
    const reconcile = new FakeReconcile();
    const s = new ReconcileScheduler({ reconcile, intervalMs: 1000, pollEveryMs: 0 });
    await s.runOnce();
    await s.runOnce();
    assert.deepEqual(reconcile.calls, [false, false]);
  });

  it('no se solapa: una vuelta en marcha se comparte', async () => {
    const reconcile = new FakeReconcile();
    reconcile.hold = true;
    const s = new ReconcileScheduler({ reconcile, intervalMs: 1000, pollEveryMs: 0 });
    const a = s.runOnce();
    const b = s.runOnce();
    assert.equal(a, b);
    reconcile.release?.();
    await a;
    assert.equal(reconcile.calls.length, 1);
  });

  it('un fallo se informa y no detiene las vueltas siguientes', async () => {
    const reconcile = new FakeReconcile();
    reconcile.fail = true;
    const errors: unknown[] = [];
    const s = new ReconcileScheduler({ reconcile, intervalMs: 1000, pollEveryMs: 0, onError: (e) => errors.push(e) });
    await s.runOnce();
    reconcile.fail = false;
    const reports: ReconcileReport[] = [];
    const s2 = new ReconcileScheduler({ reconcile, intervalMs: 1000, pollEveryMs: 0, onReport: (r) => reports.push(r) });
    await s.runOnce();
    await s2.runOnce();
    assert.equal(errors.length, 1);
    assert.equal(reports.length, 1);
  });

  it('arranca enseguida, repite cada intervalo y al parar espera la vuelta en marcha', async () => {
    const reconcile = new FakeReconcile();
    const s = new ReconcileScheduler({ reconcile, intervalMs: 20, pollEveryMs: 0 });
    s.start();
    const deadline = Date.now() + 5000;
    while (reconcile.calls.length < 3 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 5));
    await s.stop();
    const count = reconcile.calls.length;
    assert.ok(count >= 3);
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(reconcile.calls.length, count, 'parado, no hay más vueltas');
  });
});
