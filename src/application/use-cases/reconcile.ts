import type { Mirror } from '../../domain/mirror.ts';
import type { Platform } from '../../domain/platform.ts';
import type { SyncRecord } from '../../domain/sync-record.ts';
import { branchName, type BranchName, errorText, type RemoteUrl } from '../../domain/values.ts';
import type { PlatformPuller } from '../platform-puller.ts';
import type { Reconcile, ReconcileReport, ReconcileRunView, RetryPending, SyncMirror } from '../ports/in/minigit.ts';
import type { Clock } from '../ports/out/clock.ts';
import type { LocalRepositories } from '../ports/out/local-repositories.ts';
import type { MirrorCatalog } from '../ports/out/mirror-catalog.ts';
import type { RemoteGit } from '../ports/out/remote-git.ts';
import type { SyncRecordStore } from '../ports/out/sync-record-store.ts';

export interface ReconcileDeps {
  readonly catalog: MirrorCatalog;
  readonly records: SyncRecordStore;
  readonly repositories: LocalRepositories;
  readonly git: RemoteGit;
  readonly clock: Clock;
  readonly retryPending: RetryPending;
  readonly syncMirror: SyncMirror;
  readonly puller: PlatformPuller;
}

// Puesta al día periódica de todos los espejos:
// 1. Reintenta los cambios pendientes cuando les toca (espera creciente; las divergencias no, necesitan una decisión).
// 2. Replica lo que llegó a Minigit sin replicarse (servidor parado, aviso perdido).
// 3. Si se pide, consulta las plataformas por si alguna cambió (un push o un merge hecho directamente en ella).
// Un fallo en un espejo no impide los demás.
export class ReconcileUseCase implements Reconcile {
  readonly #deps: ReconcileDeps;
  #last: ReconcileRunView | null = null;
  // Último commit visto en cada plataforma para las ramas en divergencia ("espejo/plataforma/rama").
  readonly #divergedSeen = new Map<string, string>();

  constructor(deps: ReconcileDeps) {
    this.#deps = deps;
  }

  #running: Promise<ReconcileReport> | null = null;

  // Si ya hay una vuelta en marcha (la periódica o una pedida a mano), se espera a esa en lugar de empezar otra.
  execute(input: { pollPlatforms: boolean }): Promise<ReconcileReport> {
    this.#running ??= this.#run(input).finally(() => {
      this.#running = null;
    });
    return this.#running;
  }

  async #run(input: { pollPlatforms: boolean }): Promise<ReconcileReport> {
    const report = { retried: 0, synced: 0, pulled: 0, errors: [] as string[] };
    const mirrors = await this.#deps.catalog.list();
    // Primero lo de todos los espejos que no espera a las plataformas (reintentos y lo que llegó sin replicarse):
    // un push no debe quedarse esperando detrás de las consultas de los demás espejos.
    for (const mirror of mirrors) {
      try {
        await this.#local(mirror, report);
      } catch (error) {
        report.errors.push(`${mirror.name}: ${errorText(error, 500)}`);
      }
    }
    // Después, si se pide, consultar las plataformas (lo lento: una consulta por plataforma y espejo).
    if (input.pollPlatforms) {
      for (const mirror of mirrors) {
        try {
          await this.#remote(mirror, report);
        } catch (error) {
          report.errors.push(`${mirror.name}: ${errorText(error, 500)}`);
        }
      }
    }
    this.#last = { ...report, errors: [...report.errors], at: this.#deps.clock.now().toISOString(), pollPlatforms: input.pollPlatforms };
    return report;
  }

  lastRun(): ReconcileRunView | null {
    return this.#last;
  }

  async #local(mirror: Mirror, report: { retried: number; synced: number; pulled: number; errors: string[] }): Promise<void> {
    const { records, clock, retryPending, syncMirror } = this.#deps;
    const name = mirror.name;

    for (const record of await records.listFor(name)) {
      if (!record.retryDue(clock.now())) continue;
      try {
        await retryPending.execute({ mirror: name, branch: record.branch });
        report.retried += 1;
      } catch (error) {
        report.errors.push(`${name}/${record.branch}: ${(error as Error).message}`);
      }
    }

    const synced = await syncMirror.execute({ mirror: name });
    report.synced += synced.branches.length;
    for (const e of synced.errors) report.errors.push(`${name}/${e.branch}: ${e.error}`);
  }

  async #remote(mirror: Mirror, report: { retried: number; synced: number; pulled: number; errors: string[] }): Promise<void> {
    const name = mirror.name;
    for (const target of mirror.targets) {
      // Cada plataforma por separado: si una falla, las demás se consultan igual.
      try {
        await this.#poll(mirror, target.platform, target.remote, report);
      } catch (error) {
        report.errors.push(`${name}: no se pudo consultar ${target.platform}: ${(error as Error).message}`);
      }
    }
  }

  async #poll(
    mirror: Mirror,
    platform: Platform,
    remote: RemoteUrl,
    report: { pulled: number; errors: string[] },
  ): Promise<void> {
    const { records, repositories, git, puller } = this.#deps;
    const name = mirror.name;
    const { outcome, branches } = await git.listRemoteBranches({ mirror: name, platform, remote });
    if (outcome.result !== 'ok') {
      report.errors.push(`${name}: no se pudo consultar ${platform}: ${outcome.detail}`);
      return;
    }
    // Se lee después de consultar: lo traído de una plataforma anterior ya cuenta.
    const known = new Map<string, SyncRecord>((await records.listFor(name)).map((r) => [r.branch, r]));
    for (const [raw, sha] of branches) {
      let branch: BranchName;
      try {
        branch = branchName(raw);
      } catch {
        continue; // una rama que Minigit no puede replicar
      }
      const record = known.get(branch);
      const seenKey = `${name}/${platform}/${branch}`;
      if (record?.status !== 'diverged') this.#divergedSeen.delete(seenKey);
      // Lo que ya se sabe no se vuelve a traer: la referencia común y lo pendiente (lo reintenta el paso 1).
      if (record && (record.base === sha || record.pending?.commit === sha)) continue;
      // Una divergencia se vuelve a mirar solo si la plataforma cambió desde la última vez: puede que solo
      // fuera por delante (alguien hizo push en ella mientras Minigit replicaba) y entonces se adopta. Si
      // de verdad tiene otra historia, no se insiste hasta que vuelva a cambiar.
      if (record?.status === 'diverged' && this.#divergedSeen.get(seenKey) === sha) continue;
      // Sin estado pero ya en Minigit: lo replica el paso 2.
      if (!record && (await repositories.branchHead(name, branch)) === sha) continue;
      // Se apunta antes de traerla: si acaba en divergencia, la próxima vuelta no insiste con el mismo commit.
      this.#divergedSeen.set(seenKey, sha);
      await puller.pullBranch(mirror, platform, branch);
      report.pulled += 1;
    }
  }
}
