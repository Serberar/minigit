import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ArchivedAwareGit } from '../../src/application/archived-aware-git.ts';
import type { PushRequest, RemoteGit } from '../../src/application/ports/out/remote-git.ts';
import type { PushOutcome } from '../../src/domain/sync-record.ts';

const request = { mirror: 'web', platform: 'dos', remote: 'https://dos.example/yo/web.git', branch: 'main', commit: 'a'.repeat(40) } as unknown as PushRequest;

function setup(archived: boolean, pushes: PushOutcome['result'][]) {
  const calls: string[] = [];
  const git = {
    push: async () => {
      const result = pushes.shift() ?? 'ok';
      calls.push(`push:${result}`);
      return { platform: 'dos', result, detail: result === 'ok' ? '' : 'archived project' } as PushOutcome;
    },
  } as unknown as RemoteGit;
  const api = {
    repositorySettings: async () => ({ archived }),
    updateRepository: async (_p: string, _r: string, patch: { archived?: boolean }) => {
      calls.push(`archived:${patch.archived}`);
      archived = !!patch.archived;
      return { archived };
    },
  } as never;
  return { calls, git: new ArchivedAwareGit(git, api, async () => {}) };
}

describe('ArchivedAwareGit', () => {
  it('si el envío falla porque la copia está archivada, la desarchiva, reenvía y la vuelve a archivar', async () => {
    const { calls, git } = setup(true, ['failed', 'ok']);
    assert.equal((await git.push(request)).result, 'ok');
    assert.deepEqual(calls, ['push:failed', 'archived:false', 'push:ok', 'archived:true']);
  });

  it('reintenta mientras la plataforma tarda en aceptar envíos tras desarchivar', async () => {
    const { calls, git } = setup(true, ['failed', 'failed', 'failed', 'ok']);
    assert.equal((await git.push(request)).result, 'ok');
    assert.deepEqual(calls, ['push:failed', 'archived:false', 'push:failed', 'push:failed', 'push:ok', 'archived:true']);
  });

  it('la vuelve a archivar aunque todos los reenvíos fallen', async () => {
    const { calls, git } = setup(true, ['failed', 'failed', 'failed', 'failed', 'failed']);
    assert.equal((await git.push(request)).result, 'failed');
    assert.deepEqual(calls, ['push:failed', 'archived:false', 'push:failed', 'push:failed', 'push:failed', 'push:failed', 'archived:true']);
  });

  it('no toca nada si la copia no está archivada o el envío va bien', async () => {
    const a = setup(false, ['failed']);
    assert.equal((await a.git.push(request)).result, 'failed');
    assert.deepEqual(a.calls, ['push:failed']);
    const b = setup(true, ['ok']);
    await b.git.push(request);
    assert.deepEqual(b.calls, ['push:ok']);
  });
});
