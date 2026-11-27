import { DomainError } from '../../domain/errors.ts';
import type { Mirror } from '../../domain/mirror.ts';
import type { Platform } from '../../domain/platform.ts';
import type { SyncRecord } from '../../domain/sync-record.ts';
import { branchName, commitSha, mirrorName, plainText, type BranchName, type CommitSha, type MirrorName } from '../../domain/values.ts';
import type {
  LossView,
  PreviewResolution,
  ResolutionOptionView,
  ResolutionPreviewView,
  ResolveDivergence,
  SyncResultView,
} from '../ports/in/minigit.ts';
import { safely } from '../safely.ts';
import { labelsFrom, syncResultView, type LabelOf } from '../views.ts';
import type { SyncDeps } from './push-change.ts';
import { notifyIfUnsynced } from './notify-if-unsynced.ts';

const MINIGIT = 'minigit';
const COMMITS_SHOWN = 50;

// Dónde está la rama en Minigit y en cada plataforma en este momento.
interface Heads {
  readonly ours: CommitSha;
  readonly platforms: ReadonlyMap<Platform, CommitSha | null>;
}

// Lo común a la vista previa y a la resolución: comprobar que hay una divergencia y leer las puntas.
// Lo que tiene cada plataforma se trae a la zona aparte del repositorio local, para poder comparar historias.
class Divergence {
  readonly #deps: SyncDeps;

  constructor(deps: SyncDeps) {
    this.#deps = deps;
  }

  async load(mirror: string, branch: string): Promise<{ mirror: Mirror; branch: BranchName; record: SyncRecord }> {
    const name = mirrorName(mirror);
    const b = branchName(branch);
    const found = await this.#deps.catalog.get(name);
    if (!found) throw DomainError.notFound(`No existe el espejo ${name}.`);
    const record = await this.#deps.records.get(name, b);
    if (record?.status !== 'diverged') throw DomainError.conflict(`La rama ${b} no está en divergencia.`);
    return { mirror: found, branch: b, record };
  }

  async heads(mirror: Mirror, branch: BranchName): Promise<Heads> {
    const { repositories, git, connectors } = this.#deps;
    const labelOf = labelsFrom(connectors);
    const name = mirror.name;
    const ours = await repositories.branchHead(name, branch);
    if (!ours) throw DomainError.conflict(`El repositorio de Minigit ya no tiene la rama ${branch}.`);
    const platforms = new Map<Platform, CommitSha | null>();
    await Promise.all(
      mirror.targets.map(async (t) => {
        const target = { mirror: name, platform: t.platform, remote: t.remote };
        // Sin saber con certeza qué tiene cada plataforma no se puede decir qué se perdería.
        const listed = await git.listRemoteBranches(target).catch((error: unknown) => ({
          outcome: { result: 'failed', detail: error instanceof Error ? error.message : String(error) },
          branches: new Map<string, string>(),
        }));
        if (listed.outcome.result !== 'ok') {
          throw DomainError.conflict(`No se pudo consultar ${labelOf(t.platform)}: ${plainText(listed.outcome.detail)}`);
        }
        const raw = listed.branches.get(branch);
        if (raw === undefined) {
          platforms.set(t.platform, null);
          return;
        }
        let head = commitSha(raw);
        if (!(await repositories.hasCommit(name, head))) {
          const fetched = await git.fetchBranch(target, branch);
          if (fetched.outcome.result !== 'ok' || fetched.commit === null) {
            throw DomainError.conflict(`No se pudo traer ${branch} de ${labelOf(t.platform)}: ${fetched.outcome.detail}`);
          }
          head = fetched.commit;
        }
        platforms.set(t.platform, head);
      }),
    );
    // En el orden de las plataformas del espejo, para que el código de confirmación sea estable.
    const ordered = new Map(mirror.targets.map((t) => [t.platform, platforms.get(t.platform) ?? null]));
    return { ours, platforms: ordered };
  }

  confirmCode(heads: Heads): string {
    return [`${MINIGIT}:${heads.ours}`, ...[...heads.platforms].map(([p, c]) => `${p}:${c ?? '-'}`)].join(',');
  }

  async losses(name: MirrorName, heads: Heads, keep: CommitSha, labelOf: LabelOf): Promise<LossView[]> {
    const places: [string, string, CommitSha | null][] = [
      [MINIGIT, 'Minigit', heads.ours],
      ...[...heads.platforms].map(([p, c]): [string, string, CommitSha | null] => [p, labelOf(p), c]),
    ];
    const out: LossView[] = [];
    for (const [where, label, commit] of places) {
      if (commit === null || commit === keep) continue;
      const { total, commits } = await this.#deps.repositories.commitsOnlyIn(name, commit, keep, COMMITS_SHOWN);
      if (total > 0) out.push({ where, label, total, commits: commits.map((c) => ({ ...c })) });
    }
    return out;
  }
}

export class PreviewResolutionUseCase implements PreviewResolution {
  readonly #deps: SyncDeps;
  readonly #divergence: Divergence;

  constructor(deps: SyncDeps) {
    this.#deps = deps;
    this.#divergence = new Divergence(deps);
  }

  async execute(input: { mirror: string; branch: string }): Promise<ResolutionPreviewView> {
    const labelOf = labelsFrom(this.#deps.connectors);
    return this.#deps.lock.run(mirrorName(input.mirror), async () => {
      const { mirror, branch } = await this.#divergence.load(input.mirror, input.branch);
      const heads = await this.#divergence.heads(mirror, branch);
      const options: ResolutionOptionView[] = [
        {
          keep: MINIGIT,
          label: 'Quedarse con la versión de Minigit',
          commit: heads.ours,
          losses: await this.#divergence.losses(mirror.name, heads, heads.ours, labelOf),
        },
      ];
      const offered = new Set<string>([heads.ours]);
      for (const [platform, commit] of heads.platforms) {
        // Una plataforma igual que Minigit u otra ya ofrecida sería la misma opción; sin la rama, no hay versión.
        if (commit === null || offered.has(commit)) continue;
        offered.add(commit);
        options.push({
          keep: platform,
          label: `Quedarse con la versión de ${labelOf(platform)}`,
          commit,
          losses: await this.#divergence.losses(mirror.name, heads, commit, labelOf),
        });
      }
      return {
        mirror: mirror.name,
        branch,
        heads: [
          { where: MINIGIT, label: 'Minigit', commit: heads.ours },
          ...[...heads.platforms].map(([p, c]) => ({ where: p as string, label: labelOf(p), commit: c })),
        ],
        options,
        confirm: this.#divergence.confirmCode(heads),
      };
    });
  }
}

export class ResolveDivergenceUseCase implements ResolveDivergence {
  readonly #deps: SyncDeps;
  readonly #divergence: Divergence;

  constructor(deps: SyncDeps) {
    this.#deps = deps;
    this.#divergence = new Divergence(deps);
  }

  async execute(input: { mirror: string; branch: string; keep: string; confirm: string }): Promise<SyncResultView> {
    const { records, repositories, git, connectors, notifier, clock, lock } = this.#deps;
    const labelOf = labelsFrom(connectors);
    return lock.run(mirrorName(input.mirror), async () => {
      const { mirror, branch, record } = await this.#divergence.load(input.mirror, input.branch);
      const name = mirror.name;
      if (input.keep !== MINIGIT && !mirror.targets.some((t) => t.platform === input.keep)) {
        throw DomainError.validation(`"${input.keep}" no es Minigit ni una plataforma del espejo.`);
      }
      const heads = await this.#divergence.heads(mirror, branch);
      if (this.#divergence.confirmCode(heads) !== input.confirm) {
        throw DomainError.conflict('La rama ha cambiado desde que se revisó lo que se perdería. Vuelve a revisarlo.');
      }
      const keep = input.keep === MINIGIT ? heads.ours : heads.platforms.get(input.keep as Platform);
      if (!keep) throw DomainError.validation(`${labelOf(input.keep)} no tiene la rama ${branch}.`);

      // Primero Minigit: solo si nadie hizo push mientras tanto.
      if (keep !== heads.ours && !(await repositories.advanceBranch(name, branch, keep, heads.ours))) {
        throw DomainError.conflict('Ha llegado un push a Minigit mientras se resolvía. Vuelve a revisarlo.');
      }
      const outcomes = await Promise.all(
        mirror.targets.map((t) => {
          const current = heads.platforms.get(t.platform) ?? null;
          if (current === keep) return { platform: t.platform, result: 'ok' as const, detail: 'Ya tenía esta versión.' };
          const request = { mirror: name, platform: t.platform, remote: t.remote, branch, commit: keep, lease: current };
          return safely(request, () => git.push(request));
        }),
      );
      const next = record.registerResolution(keep, outcomes, mirror.platforms, clock.now(), Object.fromEntries(heads.platforms));
      await records.save(next);
      await notifyIfUnsynced(notifier, next, labelOf);
      return syncResultView(next, keep, outcomes, false, labelOf);
    });
  }
}
