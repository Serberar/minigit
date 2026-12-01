import { DomainError } from '../../domain/errors.ts';
import { MIN_TARGETS } from '../../domain/mirror.ts';
import { platformId } from '../../domain/platform.ts';
import { mirrorName, plainText, remoteUrl } from '../../domain/values.ts';
import type {
  ConfigureWebhooks,
  CreatedRepositoryView,
  CreateMirror,
  CreateMirrorInput,
  CreateMirrorView,
  OutcomeView,
  RegisterMirror,
} from '../ports/in/minigit.ts';
import type { ConnectorCatalog } from '../ports/out/connector-catalog.ts';
import type { MirrorCatalog } from '../ports/out/mirror-catalog.ts';
import type { PlatformApi } from '../ports/out/platform-api.ts';
import { labelsFrom } from '../views.ts';
import { publicBaseUrl } from './configure-webhooks.ts';

export interface CreateMirrorDeps {
  readonly catalog: MirrorCatalog;
  readonly connectors: ConnectorCatalog;
  readonly api: PlatformApi;
  readonly registerMirror: RegisterMirror;
  readonly configureWebhooks: ConfigureWebhooks;
  readonly baseUrl: string;
}

const OWNER = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/;
// Nombre de un repositorio en una plataforma: el del espejo, pero admite mayúsculas.
const REPOSITORY = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;

// Crear un espejo desde cero: el repositorio se crea en cada plataforma por su API (si ya existía, se usa),
// se registra el espejo con esas direcciones y se configuran los webhooks.
// Si una plataforma no puede crear su repositorio, no se registra nada y se dice qué se creó ya, para poder
// repetirlo (los que ya existen se reutilizan).
export class CreateMirrorUseCase implements CreateMirror {
  readonly #deps: CreateMirrorDeps;

  constructor(deps: CreateMirrorDeps) {
    this.#deps = deps;
  }

  async execute(input: CreateMirrorInput): Promise<CreateMirrorView> {
    const { catalog, connectors, api, registerMirror, configureWebhooks, baseUrl } = this.#deps;
    const name = mirrorName(input.name);
    const labelOf = labelsFrom(connectors);
    const description = plainText(input.description ?? '', 300);
    const repoName = input.repositoryName?.trim() || name;
    if (!REPOSITORY.test(repoName) || repoName.endsWith('.git')) throw DomainError.validation(`Nombre de repositorio no válido: "${input.repositoryName}".`);

    const platforms = input.platforms.map((p) => ({ platform: platformId(p.platform), owner: p.owner?.trim() || null }));
    const existing = input.existing ? { platform: platformId(input.existing.platform), remote: remoteUrl(input.existing.remote) } : null;
    if (existing && !connectors.accepts(existing.platform, existing.remote)) {
      throw DomainError.validation(`${existing.remote} no es un repositorio de ${labelOf(existing.platform)}.`);
    }
    const all = [...(existing ? [existing.platform] : []), ...platforms.map((p) => p.platform)];
    if (all.length < MIN_TARGETS) throw DomainError.validation(`Un espejo necesita al menos ${MIN_TARGETS} plataformas.`);
    if (new Set(all).size !== all.length) {
      throw DomainError.validation('Cada plataforma solo puede aparecer una vez en un espejo.');
    }
    for (const p of platforms) {
      if (p.owner !== null && (!OWNER.test(p.owner) || p.owner.split('/').some((part) => part === '..' || part === '.' || part === ''))) {
        throw DomainError.validation(`Cuenta u organización no válida: "${p.owner}".`);
      }
      if (!api.canAutomate(p.platform)) {
        throw DomainError.validation(`Falta el token de ${labelOf(p.platform)} para crear el repositorio.`);
      }
    }
    if (await catalog.get(name)) throw DomainError.conflict(`Ya existe un espejo llamado ${name}.`);

    const repositories: CreatedRepositoryView[] = [];
    for (const p of platforms) {
      try {
        const created = await api.createRepository(p.platform, { owner: p.owner, name: repoName, private: input.private, description });
        repositories.push({ platform: p.platform, label: labelOf(p.platform), remote: created.remote, created: created.created });
      } catch (error) {
        const done = repositories.filter((r) => r.created).map((r) => `${r.label} (${r.remote})`);
        throw DomainError.conflict(
          `No se pudo crear el repositorio en ${labelOf(p.platform)}: ${plainText(error instanceof Error ? error.message : String(error))}` +
            (done.length ? ` Ya se crearon: ${done.join(', ')}; al repetir se reutilizarán.` : ''),
        );
      }
    }

    const targets = [...(existing ? [existing] : []), ...repositories.map((r) => ({ platform: r.platform, remote: r.remote }))];
    const mirror = await registerMirror.execute({ name, targets });
    const notes: string[] = [];
    let webhooks: OutcomeView[] = [];
    if (publicBaseUrl(baseUrl)) {
      webhooks = await configureWebhooks.execute({ mirror: name });
    } else {
      notes.push('Sin dirección pública (MINIGIT_PUBLIC_URL) no se han configurado los webhooks: los push hechos directamente en una plataforma no llegarán solos.');
    }
    return { mirror, repositories, webhooks, notes };
  }
}
