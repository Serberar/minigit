import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { platformId, type Platform } from '../../src/domain/platform.ts';
import { HISTORY_LIMIT, SyncRecord, type PushOutcome } from '../../src/domain/sync-record.ts';
import { branchName, commitSha, mirrorName } from '../../src/domain/values.ts';

const A = commitSha('a'.repeat(40));
const B = commitSha('b'.repeat(40));
const at = new Date('2026-01-01T00:00:00Z');
const UNO = platformId('uno');
const DOS = platformId('dos');
const TRES = platformId('tres');
const ALL = [UNO, DOS, TRES];
const ok = (platform: Platform): PushOutcome => ({ platform, result: 'ok', detail: '' });
const failed = (platform: Platform): PushOutcome => ({ platform, result: 'failed', detail: 'red' });
const rejected = (platform: Platform): PushOutcome => ({ platform, result: 'rejected', detail: 'nff' });
const start = () => SyncRecord.start(mirrorName('m'), branchName('main'));

describe('SyncRecord', () => {
  it('si todas las plataformas van bien, el commit pasa a ser la referencia común', () => {
    const r = start().registerPush(A, [ok(UNO), ok(DOS), ok(TRES)], ALL, at);
    assert.equal(r.status, 'in_sync');
    assert.equal(r.base, A);
    assert.equal(r.pending, null);
    assert.ok(r.isSyncedAt(A));
  });

  it('si una falla, el cambio queda pendiente y la referencia no se mueve', () => {
    const synced = start().registerPush(A, [ok(UNO), ok(DOS), ok(TRES)], ALL, at);
    const r = synced.registerPush(B, [ok(UNO), failed(DOS), ok(TRES)], ALL, at);
    assert.equal(r.status, 'pending');
    assert.equal(r.base, A);
    assert.deepEqual(r.pending?.failed, ['dos']);
    assert.equal(r.pending?.commit, B);
    assert.ok(!r.isSyncedAt(B));
  });

  it('un rechazo por historia distinta es una divergencia, aunque otra solo haya fallado', () => {
    const r = start().registerPush(A, [rejected(UNO), failed(DOS), ok(TRES)], ALL, at);
    assert.equal(r.status, 'diverged');
    assert.equal(r.base, null);
    assert.deepEqual(r.platformsToRetry(), ['uno', 'dos']);
  });

  it('el reintento solo cubre las plataformas que fallaron y conserva las demás', () => {
    const pending = start().registerPush(A, [ok(UNO), failed(DOS), failed(TRES)], ALL, at);
    assert.throws(() => pending.registerRetry([ok(UNO), ok(DOS), ok(TRES)], at), /Se esperaban/);
    const partial = pending.registerRetry([ok(DOS), failed(TRES)], at);
    assert.equal(partial.status, 'pending');
    assert.deepEqual(partial.pending?.failed, ['tres']);
    const done = partial.registerRetry([ok(TRES)], at);
    assert.equal(done.status, 'in_sync');
    assert.equal(done.base, A);
    assert.equal(done.history[0]?.kind, 'retry');
    assert.deepEqual(done.history[0]?.outcomes.map((o) => o.result), ['ok', 'ok', 'ok']);
  });

  it('no se puede reintentar sin nada pendiente', () => {
    const r = start().registerPush(A, [ok(UNO), ok(DOS)], [UNO, DOS], at);
    assert.throws(() => r.platformsToRetry(), (e: unknown) => (e as { kind?: string }).kind === 'conflict');
  });

  it('exige un resultado de cada plataforma del espejo', () => {
    assert.throws(() => start().registerPush(A, [ok(UNO)], [UNO, DOS], at), /Se esperaban/);
    assert.throws(() => start().registerPush(A, [ok(UNO), ok(UNO)], [UNO, DOS], at), /Se esperaban/);
    assert.throws(() => start().registerPush(A, [], [], at), /No hay plataformas/);
  });

  it('registra la primera migración como tal', () => {
    const r = start().registerPush(A, [ok(UNO), ok(DOS)], [UNO, DOS], at, 'migration');
    assert.equal(r.history[0]?.kind, 'migration');
  });

  it('limita el historial y sobrevive a guardarse y restaurarse', () => {
    let r = start();
    for (let i = 0; i < HISTORY_LIMIT + 5; i++) r = r.registerPush(i % 2 ? A : B, [ok(UNO), failed(DOS)], [UNO, DOS], at);
    assert.equal(r.history.length, HISTORY_LIMIT);
    const restored = SyncRecord.restore(JSON.parse(JSON.stringify(r.toSnapshot())));
    assert.deepEqual(restored.toSnapshot(), r.toSnapshot());
  });

  it('es inmutable', () => {
    const r = start();
    r.registerPush(A, [ok(UNO), ok(DOS)], [UNO, DOS], at);
    assert.equal(r.status, 'new');
    assert.throws(() => Object.assign(r, { status: 'in_sync' }));
  });
});
