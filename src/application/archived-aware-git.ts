import type { PushOutcome } from '../domain/sync-record.ts';
import type { BranchName } from '../domain/values.ts';
import type { PlatformApi } from './ports/out/platform-api.ts';
import type { FetchedBranch, PushRequest, RemoteGit, RemoteTarget } from './ports/out/remote-git.ts';

type Api = Pick<PlatformApi, 'repositorySettings' | 'updateRepository'>;

// Un proyecto archivado es de solo lectura: las plataformas rechazan cualquier envío. Si un envío falla y la copia
// está archivada, se desarchiva, se repite el envío y se vuelve a archivar (pase lo que pase), para que el
// archivado no deje la copia pendiente para siempre. Lo que solo lee no cambia.
export class ArchivedAwareGit implements RemoteGit {
  readonly #git: RemoteGit;
  readonly #api: Api;

  readonly #wait: (ms: number) => Promise<void>;

  // Algunas plataformas tardan unos segundos en aceptar envíos tras desarchivar: el envío se repite con esperas crecientes.
  constructor(git: RemoteGit, api: Api, wait: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms))) {
    this.#git = git;
    this.#api = api;
    this.#wait = wait;
  }

  push(request: PushRequest): Promise<PushOutcome> {
    return this.#writing(request, () => this.#git.push(request));
  }

  pushTags(target: RemoteTarget): Promise<PushOutcome> {
    return this.#writing(target, () => this.#git.pushTags(target));
  }

  deleteRemoteRef(target: RemoteTarget, ref: string, expected: string): Promise<PushOutcome> {
    return this.#writing(target, () => this.#git.deleteRemoteRef(target, ref, expected));
  }

  fetchAll(target: RemoteTarget): Promise<PushOutcome> {
    return this.#git.fetchAll(target);
  }

  fetchBranch(target: RemoteTarget, branch: BranchName): Promise<FetchedBranch> {
    return this.#git.fetchBranch(target, branch);
  }

  fetchTags(target: RemoteTarget): Promise<PushOutcome> {
    return this.#git.fetchTags(target);
  }

  listRemoteTags(target: RemoteTarget): ReturnType<RemoteGit['listRemoteTags']> {
    return this.#git.listRemoteTags(target);
  }

  listRemoteBranches(target: RemoteTarget): ReturnType<RemoteGit['listRemoteBranches']> {
    return this.#git.listRemoteBranches(target);
  }

  async #writing(target: RemoteTarget, operation: () => Promise<PushOutcome>): Promise<PushOutcome> {
    const first = await operation();
    if (first.result !== 'failed') return first; // rejected es una divergencia, no un archivado
    const settings = await this.#api.repositorySettings(target.platform, target.remote).catch(() => null);
    if (!settings?.archived) return first;
    try {
      await this.#api.updateRepository(target.platform, target.remote, { archived: false });
    } catch (error) {
      return { ...first, detail: `${first.detail}\nLa copia está archivada y no se pudo desarchivar: ${message(error)}` };
    }
    let second = first;
    for (const delay of [0, 2_000, 4_000, 8_000]) {
      if (delay > 0) await this.#wait(delay);
      second = await operation().catch((error: unknown): PushOutcome => ({ platform: target.platform, result: 'failed', detail: message(error) }));
      if (second.result !== 'failed') break;
    }
    try {
      await this.#api.updateRepository(target.platform, target.remote, { archived: true });
    } catch (error) {
      return { ...second, detail: `${second.detail}\nNo se pudo volver a archivar la copia: ${message(error)}`.trim() };
    }
    return second;
  }
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
