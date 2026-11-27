import { DomainError } from '../../domain/errors.ts';
import { mirrorName } from '../../domain/values.ts';
import type { PushTags, TagsResultView } from '../ports/in/minigit.ts';
import type { RemoteTarget } from '../ports/out/remote-git.ts';
import { safely } from '../safely.ts';
import { labelsFrom, outcomeView } from '../views.ts';
import type { SyncDeps } from './push-change.ts';

export class PushTagsUseCase implements PushTags {
  readonly #deps: SyncDeps;

  constructor(deps: SyncDeps) {
    this.#deps = deps;
  }

  async execute(input: { mirror: string }): Promise<TagsResultView> {
    const name = mirrorName(input.mirror);
    const { catalog, git, connectors, lock } = this.#deps;
    const labelOf = labelsFrom(connectors);

    return lock.run(name, async () => {
      const mirror = await catalog.get(name);
      if (!mirror) throw DomainError.notFound(`No existe el espejo ${name}.`);
      const outcomes = await Promise.all(
        mirror.targets.map((t) => {
          const target: RemoteTarget = { mirror: name, platform: t.platform, remote: t.remote };
          return safely(target, () => git.pushTags(target));
        }),
      );
      return { mirror: name, outcomes: outcomes.map((o) => outcomeView(o, labelOf)) };
    });
  }
}
