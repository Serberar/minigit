import type { Mirror } from '../domain/mirror.ts';
import type { Platform } from '../domain/platform.ts';
import type { BranchName } from '../domain/values.ts';
import type { KeyedLock } from './keyed-lock.ts';
import type { PushChange, PushTags } from './ports/in/minigit.ts';
import type { ConnectorCatalog } from './ports/out/connector-catalog.ts';
import type { LocalRepositories } from './ports/out/local-repositories.ts';
import type { Notifier } from './ports/out/notifier.ts';
import type { RemoteGit, RemoteTarget } from './ports/out/remote-git.ts';
import { labelsFrom } from './views.ts';

export interface PlatformPullerDeps {
  readonly repositories: LocalRepositories;
  readonly git: RemoteGit;
  readonly connectors: ConnectorCatalog;
  readonly notifier: Notifier;
  readonly lock: KeyedLock;
  readonly pushChange: PushChange;
  readonly pushTags: PushTags;
}

// Trae a Minigit un cambio hecho directamente en una plataforma (lo usan los webhooks y la consulta
// periódica de las plataformas). Si es un avance limpio sobre la rama de Minigit, la adopta y la replica en
// las demás; si la plataforma va por detrás, le envía lo de Minigit; si tiene otra historia, queda como
// divergencia sin sobrescribir nada.
export class PlatformPuller {
  readonly #deps: PlatformPullerDeps;

  constructor(deps: PlatformPullerDeps) {
    this.#deps = deps;
  }

  async pullBranch(mirror: Mirror, platform: Platform, branch: BranchName): Promise<void> {
    const { git, repositories, lock, pushChange, notifier, connectors } = this.#deps;
    const labelOf = labelsFrom(connectors);
    const name = mirror.name;
    const target: RemoteTarget = { mirror: name, platform, remote: mirror.remoteFor(platform) };

    const head = await lock.run(name, async () => {
      const fetched = await git.fetchBranch(target, branch);
      if (fetched.outcome.result !== 'ok' || fetched.commit === null) {
        await notifier.incident({
          mirror: name,
          title: `No se pudo traer ${branch} de ${labelOf(platform)}`,
          detail: fetched.outcome.detail || 'La rama no existe en la plataforma.',
        });
        return null;
      }
      const theirs = fetched.commit;
      // Dos intentos: si un push a Minigit se adelanta, se vuelve a mirar.
      for (let attempt = 0; attempt < 2; attempt++) {
        const ours = await repositories.branchHead(name, branch);
        if (ours === theirs) return ours;
        if (ours !== null && !(await repositories.isAncestor(name, ours, theirs))) {
          // La plataforma va por detrás (se le enviará lo de Minigit) o tiene otra historia (divergencia).
          return ours;
        }
        if (await repositories.advanceBranch(name, branch, theirs, ours)) return theirs;
      }
      return repositories.branchHead(name, branch);
    });
    if (head === null) return;
    // Se envía a todas las plataformas aunque la rama pareciera sincronizada: así una plataforma con otra
    // historia queda marcada como divergencia y las que iban por detrás se ponen al día.
    await pushChange.execute({ mirror: name, branch, commit: head, recheck: true });
  }

  async pullTags(mirror: Mirror, platform: Platform): Promise<void> {
    const { git, lock, pushTags, notifier, connectors } = this.#deps;
    const name = mirror.name;
    const target: RemoteTarget = { mirror: name, platform, remote: mirror.remoteFor(platform) };
    const fetched = await lock.run(name, () => git.fetchTags(target));
    if (fetched.result !== 'ok') {
      await notifier.incident({
        mirror: name,
        title: `No se pudieron traer las etiquetas de ${labelsFrom(connectors)(platform)}`,
        detail: fetched.detail,
      });
    }
    await pushTags.execute({ mirror: name });
  }
}
