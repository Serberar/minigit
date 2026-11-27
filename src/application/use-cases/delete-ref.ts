import { DomainError } from '../../domain/errors.ts';
import type { Mirror } from '../../domain/mirror.ts';
import type { Platform } from '../../domain/platform.ts';
import type { PushOutcome } from '../../domain/sync-record.ts';
import { branchName, mirrorName, plainText, tagName } from '../../domain/values.ts';
import type { DeleteRef, PreviewRefDeletion, RefDeletionPreviewView, RefDeletionView, RefKind } from '../ports/in/minigit.ts';
import type { RemoteTarget } from '../ports/out/remote-git.ts';
import { safely } from '../safely.ts';
import { labelsFrom, outcomeView } from '../views.ts';
import type { SyncDeps } from './push-change.ts';

const MINIGIT = 'minigit';

interface Located {
  readonly mirror: Mirror;
  readonly kind: RefKind;
  readonly name: string;
  // Referencia completa: refs/heads/... o refs/tags/...
  readonly ref: string;
  readonly ours: string | null;
  readonly platforms: ReadonlyMap<Platform, string | null>;
}

// Lo común a la vista previa y al borrado: validar y ver dónde está la rama o etiqueta ahora mismo.
class RefLocator {
  readonly #deps: SyncDeps;

  constructor(deps: SyncDeps) {
    this.#deps = deps;
  }

  async locate(input: { mirror: string; kind: RefKind; name: string }): Promise<Located> {
    const { catalog, repositories, git, connectors } = this.#deps;
    const labelOf = labelsFrom(connectors);
    const mirror = await catalog.get(mirrorName(input.mirror));
    if (!mirror) throw DomainError.notFound(`No existe el espejo ${input.mirror}.`);
    const name = mirror.name;
    let ref: string;
    let ours: string | null;
    if (input.kind === 'branch') {
      const branch = branchName(input.name);
      if ((await repositories.defaultBranch(name)) === branch) {
        throw DomainError.validation(`${branch} es la rama por defecto: no se puede borrar.`);
      }
      ref = `refs/heads/${branch}`;
      ours = await repositories.branchHead(name, branch);
    } else {
      const tag = tagName(input.name);
      ref = `refs/tags/${tag}`;
      ours = await repositories.tagTarget(name, tag);
    }

    const platforms = new Map<Platform, string | null>();
    await Promise.all(
      mirror.targets.map(async (t) => {
        const target: RemoteTarget = { mirror: name, platform: t.platform, remote: t.remote };
        // Sin saber con certeza qué tiene cada plataforma no se borra nada.
        const listed = await (input.kind === 'branch'
          ? git.listRemoteBranches(target).then((r) => ({ outcome: r.outcome, refs: r.branches }))
          : git.listRemoteTags(target).then((r) => ({ outcome: r.outcome, refs: r.tags }))
        ).catch((error: unknown) => ({
          outcome: { result: 'failed', detail: error instanceof Error ? error.message : String(error) },
          refs: new Map<string, string>(),
        }));
        if (listed.outcome.result !== 'ok') {
          throw DomainError.conflict(`No se pudo consultar ${labelOf(t.platform)}: ${plainText(listed.outcome.detail)}`);
        }
        platforms.set(t.platform, listed.refs.get(input.name) ?? null);
      }),
    );
    const ordered = new Map(mirror.targets.map((t) => [t.platform, platforms.get(t.platform) ?? null]));
    if (ours === null && [...ordered.values()].every((c) => c === null)) {
      const what = input.kind === 'branch' ? 'La rama' : 'La etiqueta';
      throw DomainError.notFound(`${what} ${input.name} no existe en Minigit ni en ninguna plataforma.`);
    }
    return { mirror, kind: input.kind, name: input.name, ref, ours, platforms: ordered };
  }

  confirmCode(l: Located): string {
    const places = [`${MINIGIT}:${l.ours ?? '-'}`, ...[...l.platforms].map(([p, c]) => `${p}:${c ?? '-'}`)];
    return `${l.kind}:${l.name}|${places.join(',')}`;
  }
}

export class PreviewRefDeletionUseCase implements PreviewRefDeletion {
  readonly #deps: SyncDeps;
  readonly #locator: RefLocator;

  constructor(deps: SyncDeps) {
    this.#deps = deps;
    this.#locator = new RefLocator(deps);
  }

  async execute(input: { mirror: string; kind: RefKind; name: string }): Promise<RefDeletionPreviewView> {
    const labelOf = labelsFrom(this.#deps.connectors);
    return this.#deps.lock.run(mirrorName(input.mirror), async () => {
      const l = await this.#locator.locate(input);
      return {
        mirror: l.mirror.name,
        kind: l.kind,
        name: l.name,
        places: [
          { where: MINIGIT, label: 'Minigit', commit: l.ours },
          ...[...l.platforms].map(([p, c]) => ({ where: p as string, label: labelOf(p), commit: c })),
        ],
        confirm: this.#locator.confirmCode(l),
      };
    });
  }
}

export class DeleteRefUseCase implements DeleteRef {
  readonly #deps: SyncDeps;
  readonly #locator: RefLocator;

  constructor(deps: SyncDeps) {
    this.#deps = deps;
    this.#locator = new RefLocator(deps);
  }

  async execute(input: { mirror: string; kind: RefKind; name: string; confirm: string }): Promise<RefDeletionView> {
    const { records, repositories, git, connectors, lock } = this.#deps;
    const labelOf = labelsFrom(connectors);
    return lock.run(mirrorName(input.mirror), async () => {
      const l = await this.#locator.locate(input);
      if (this.#locator.confirmCode(l) !== input.confirm) {
        throw DomainError.conflict('Ha cambiado desde que se revisó dónde estaba. Vuelve a revisarlo.');
      }
      const name = l.mirror.name;

      // Primero las plataformas, cada una solo si sigue donde estaba.
      const outcomes: PushOutcome[] = await Promise.all(
        l.mirror.targets.map((t) => {
          const expected = l.platforms.get(t.platform) ?? null;
          if (expected === null) return { platform: t.platform, result: 'ok' as const, detail: 'No estaba.' };
          const target: RemoteTarget = { mirror: name, platform: t.platform, remote: t.remote };
          return safely(target, () => git.deleteRemoteRef(target, l.ref, expected));
        }),
      );
      const view = (deleted: boolean, note: string | null): RefDeletionView => ({
        mirror: name,
        kind: l.kind,
        name: l.name,
        deleted,
        note,
        outcomes: outcomes.map((o) => outcomeView(o, labelOf)),
      });

      // Minigit la conserva si alguna plataforma no la borró: así nada la devuelve a las demás por error y
      // el borrado se puede repetir.
      const failed = outcomes.filter((o) => o.result !== 'ok').map((o) => labelOf(o.platform));
      if (failed.length > 0) {
        return view(false, `No se borró en ${failed.join(', ')}. Minigit la conserva; repite el borrado cuando se pueda.`);
      }
      if (l.ours !== null && !(await repositories.deleteRef(name, l.ref, l.ours))) {
        return view(false, 'Ha llegado un push a Minigit mientras se borraba: la rama sigue y se vuelve a replicar.');
      }
      if (l.kind === 'branch') await records.remove(name, branchName(l.name));
      return view(true, null);
    });
  }
}
