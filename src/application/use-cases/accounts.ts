import { DomainError } from '../../domain/errors.ts';
import { platformId } from '../../domain/platform.ts';
import { errorText, plainText } from '../../domain/values.ts';
import type {
  AccountView,
  AdoptRepository,
  AdoptRepositoryInput,
  AdoptRepositoryView,
  CreateMirror,
  ListAccounts,
  ListPlatformRepositories,
  MigrateMirror,
  PlatformRepositoryView,
} from '../ports/in/minigit.ts';
import type { ConnectorCatalog } from '../ports/out/connector-catalog.ts';
import type { MirrorCatalog } from '../ports/out/mirror-catalog.ts';
import type { PlatformApi } from '../ports/out/platform-api.ts';
import { labelsFrom } from '../views.ts';

// Cuántos repositorios de una cuenta se listan como mucho.
export const REPOSITORY_LIMIT = 500;


// Las cuentas: cada conector con sus credenciales y, si puede usar la API, a qué cuenta pertenece el token.
export class ListAccountsUseCase implements ListAccounts {
  readonly #deps: { readonly connectors: ConnectorCatalog; readonly api: PlatformApi };

  constructor(deps: { connectors: ConnectorCatalog; api: PlatformApi }) {
    this.#deps = deps;
  }

  async execute(): Promise<AccountView[]> {
    const { connectors, api } = this.#deps;
    return Promise.all(
      connectors.list().map(async (c) => {
        const automate = api.canAutomate(c.id);
        let account: AccountView['account'] = null;
        let error: string | null = null;
        let permissions: AccountView['permissions'] = null;
        if (automate) {
          const [who, granted] = await Promise.allSettled([api.account(c.id), api.tokenPermissions(c.id)]);
          if (who.status === 'fulfilled') account = { login: plainText(who.value.login, 100), name: plainText(who.value.name, 200) };
          else error = errorText(who.reason);
          // Que no se pueda saber no es un error: simplemente no se avisa.
          if (!error && granted.status === 'fulfilled' && granted.value) {
            permissions = {
              missing: granted.value.missing.map((m) => ({ name: plainText(m.name, 50), why: plainText(m.why, 300), feature: m.feature })),
              howToFix: plainText(granted.value.howToFix, 500),
            };
          }
        }
        return { platform: c.id, label: c.label, configured: c.configured, automate, account, error, permissions };
      }),
    );
  }
}

// Los repositorios de una cuenta, y el espejo que ya usa cada uno (si alguno).
export class ListPlatformRepositoriesUseCase implements ListPlatformRepositories {
  readonly #deps: { readonly catalog: MirrorCatalog; readonly connectors: ConnectorCatalog; readonly api: PlatformApi };

  constructor(deps: { catalog: MirrorCatalog; connectors: ConnectorCatalog; api: PlatformApi }) {
    this.#deps = deps;
  }

  async execute(input: { platform: string }): Promise<PlatformRepositoryView[]> {
    const { catalog, connectors, api } = this.#deps;
    const platform = platformId(input.platform);
    if (!connectors.list().some((c) => c.id === platform)) throw DomainError.notFound(`No hay un conector ${platform}.`);
    if (!api.canAutomate(platform)) throw DomainError.validation(`Falta el token de ${labelsFrom(connectors)(platform)} para usar su API.`);
    let repos;
    try {
      repos = await api.listRepositories(platform, REPOSITORY_LIMIT);
    } catch (error) {
      throw DomainError.conflict(errorText(error));
    }
    const mirrors = await catalog.list();
    return repos
      .filter((r) => r.remote && connectors.accepts(platform, r.remote))
      .map((r) => ({
        fullName: plainText(r.fullName, 300),
        name: plainText(r.name, 200),
        owner: plainText(r.owner, 200),
        private: r.private,
        description: plainText(r.description, 500),
        remote: r.remote,
        webUrl: /^https:\/\//.test(r.webUrl) ? r.webUrl : '',
        updatedAt: r.updatedAt,
        defaultBranch: r.defaultBranch,
        archived: r.archived,
        mirror: mirrors.find((m) => m.usesRepository(r.remote))?.name ?? null,
      }));
  }
}

// Convertir en espejo un repositorio que ya existe en una plataforma: se crean (o reutilizan) los repositorios
// de las demás, se registra el espejo con todos y se hace la primera migración desde el que ya existía.
export class AdoptRepositoryUseCase implements AdoptRepository {
  readonly #deps: { readonly createMirror: CreateMirror; readonly migrateMirror: MigrateMirror };

  constructor(deps: { createMirror: CreateMirror; migrateMirror: MigrateMirror }) {
    this.#deps = deps;
  }

  async execute(input: AdoptRepositoryInput): Promise<AdoptRepositoryView> {
    const created = await this.#deps.createMirror.execute({
      name: input.name,
      repositoryName: input.repositoryName,
      private: input.private,
      description: input.description ?? '',
      platforms: input.targets,
      existing: { platform: input.platform, remote: input.remote },
    });
    // Un repositorio vacío también se convierte: el espejo queda listo y se llenará con el primer push.
    let migration;
    try {
      migration = await this.#deps.migrateMirror.execute({ mirror: created.mirror.name, source: input.platform, allowEmpty: true });
    } catch (error) {
      // El espejo ya existe: se dice claramente que falta la copia y cómo repetirla.
      const reason = errorText(error, 500);
      throw DomainError.conflict(`El espejo ${created.mirror.name} se ha creado, pero la primera copia desde su plataforma falló: ${reason} Repítela con "Migrar" en la pestaña Ramas del espejo, o volviendo a convertirlo.`);
    }
    return { ...created, migration };
  }
}
