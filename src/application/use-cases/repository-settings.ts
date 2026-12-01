import { DomainError } from '../../domain/errors.ts';
import type { Platform } from '../../domain/platform.ts';
import { branchName, mirrorName, plainText } from '../../domain/values.ts';
import type { KeyedLock } from '../keyed-lock.ts';
import type {
  OutcomeView,
  PlatformSettingsView,
  RepositorySettings as RepositorySettingsPort,
  RepositorySettingsInput,
  RepositorySettingsView,
} from '../ports/in/minigit.ts';
import type { ConnectorCatalog } from '../ports/out/connector-catalog.ts';
import type { LocalRepositories } from '../ports/out/local-repositories.ts';
import type { MirrorCatalog } from '../ports/out/mirror-catalog.ts';
import type { PlatformApi, RepositoryPatch } from '../ports/out/platform-api.ts';
import { labelsFrom } from '../views.ts';

export interface RepositorySettingsDeps {
  readonly catalog: MirrorCatalog;
  readonly connectors: ConnectorCatalog;
  readonly api: PlatformApi;
  readonly repositories: LocalRepositories;
  readonly lock: KeyedLock;
}

// Nombre de repositorio que aceptan las forjas habituales.
const REPO_NAME = /^[A-Za-z0-9._-]{1,100}$/;
const message = (error: unknown) => plainText(error instanceof Error ? error.message : String(error), 300);

// Ajustes del repositorio en todas las plataformas de un espejo a la vez: visibilidad, descripción, nombre,
// archivado y rama por defecto. Cada plataforma da su resultado; si se renombra, el espejo pasa a usar las
// direcciones nuevas, y si cambia la rama por defecto, Minigit también la cambia.
export class RepositorySettingsUseCase implements RepositorySettingsPort {
  readonly #deps: RepositorySettingsDeps;

  constructor(deps: RepositorySettingsDeps) {
    this.#deps = deps;
  }

  async get(input: { mirror: string }): Promise<RepositorySettingsView> {
    const { catalog, connectors, api, repositories } = this.#deps;
    const labelOf = labelsFrom(connectors);
    const mirror = await catalog.get(mirrorName(input.mirror));
    if (!mirror) throw DomainError.notFound(`No existe el espejo ${input.mirror}.`);
    const platforms: PlatformSettingsView[] = await Promise.all(
      mirror.targets.map(async (t) => {
        const base = { platform: t.platform as string, label: labelOf(t.platform), remote: t.remote as string };
        if (!api.canAutomate(t.platform)) return { ...base, settings: null, error: 'Sin token para usar la API de esta plataforma.' };
        try {
          const s = await api.repositorySettings(t.platform, t.remote);
          return { ...base, settings: { ...s, description: plainText(s.description, 1000), webUrl: /^https:\/\//.test(s.webUrl) ? s.webUrl : '' }, error: null };
        } catch (error) {
          return { ...base, settings: null, error: message(error) };
        }
      }),
    );
    return { mirror: mirror.name, defaultBranch: await repositories.defaultBranch(mirror.name), platforms };
  }

  async update(input: RepositorySettingsInput): Promise<{ outcomes: OutcomeView[]; settings: RepositorySettingsView }> {
    const { catalog, connectors, api, repositories, lock } = this.#deps;
    const labelOf = labelsFrom(connectors);
    const name = mirrorName(input.mirror);
    const patch = this.#patch(input);
    if (Object.keys(patch).length === 0) throw DomainError.validation('No hay nada que cambiar.');

    const outcomes = await lock.run(name, async () => {
      const mirror = await catalog.get(name);
      if (!mirror) throw DomainError.notFound(`No existe el espejo ${name}.`);
      if (patch.defaultBranch !== undefined && !(await repositories.branchHead(name, branchName(patch.defaultBranch)))) {
        throw DomainError.validation(`Minigit no tiene la rama ${patch.defaultBranch}: haz push de ella antes de hacerla la rama por defecto.`);
      }
      const renamed = new Map<Platform, string>();
      const results: OutcomeView[] = await Promise.all(
        mirror.targets.map(async (t) => {
          const label = labelOf(t.platform);
          if (!api.canAutomate(t.platform)) return { platform: t.platform, label, result: 'failed' as const, detail: 'Sin token para usar la API de esta plataforma.' };
          try {
            let own = patch;
            if (patch.archived !== undefined) {
              const current = await api.repositorySettings(t.platform, t.remote).catch(() => null);
              if (current && current.archived === patch.archived) {
                const { archived: _same, ...rest } = patch;
                if (Object.keys(rest).length === 0) return { platform: t.platform, label, result: 'ok' as const, detail: patch.archived ? 'Ya estaba archivado.' : 'No estaba archivado.' };
                own = rest;
              }
            }
            const s = await api.updateRepository(t.platform, t.remote, own);
            if (s.remote && s.remote !== t.remote) renamed.set(t.platform, s.remote);
            return { platform: t.platform, label, result: 'ok' as const, detail: 'Cambiado.' };
          } catch (error) {
            return { platform: t.platform, label, result: 'failed' as const, detail: message(error) };
          }
        }),
      );
      // Las direcciones nuevas (al renombrar), solo si el conector las reconoce como suyas.
      if (renamed.size > 0) {
        const targets = mirror.targets.map((t) => {
          const next = renamed.get(t.platform);
          return { platform: t.platform, remote: next && connectors.accepts(t.platform, next) ? next : t.remote };
        });
        await catalog.save(mirror.withTargets(targets));
      }
      // Archivado en todas sus plataformas: Minigit tampoco admite push (y al desarchivarlo, vuelve a admitirlos).
      if (patch.archived !== undefined && results.every((r) => r.result === 'ok')) await repositories.setArchived(name, patch.archived);
      if (patch.defaultBranch !== undefined && results.some((r) => r.result === 'ok')) {
        await repositories.setDefaultBranch(name, branchName(patch.defaultBranch));
      }
      return results;
    });
    return { outcomes, settings: await this.get({ mirror: name }) };
  }

  #patch(input: RepositorySettingsInput): RepositoryPatch {
    const patch: { -readonly [K in keyof RepositoryPatch]: RepositoryPatch[K] } = {};
    if (input.name !== undefined) {
      if (!REPO_NAME.test(input.name) || input.name === '.' || input.name === '..' || input.name.endsWith('.git')) {
        throw DomainError.validation(`Nombre de repositorio no válido: "${input.name}".`);
      }
      patch.name = input.name;
    }
    if (input.description !== undefined) patch.description = plainText(input.description, 350).replace(/\n+/g, ' ');
    if (input.private !== undefined) patch.private = input.private;
    if (input.archived !== undefined) patch.archived = input.archived;
    if (input.defaultBranch !== undefined) patch.defaultBranch = branchName(input.defaultBranch);
    return patch;
  }
}
