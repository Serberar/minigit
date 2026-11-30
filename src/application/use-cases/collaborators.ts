import { DomainError } from '../../domain/errors.ts';
import { platformId, type Platform } from '../../domain/platform.ts';
import { mirrorName, plainText } from '../../domain/values.ts';
import type { Mirror } from '../../domain/mirror.ts';
import type { Collaborators, CollaboratorsView, OutcomeView, PermissionView } from '../ports/in/minigit.ts';
import type { ConnectorCatalog } from '../ports/out/connector-catalog.ts';
import type { MirrorCatalog } from '../ports/out/mirror-catalog.ts';
import type { PlatformApi } from '../ports/out/platform-api.ts';
import { labelsFrom } from '../views.ts';

export interface CollaboratorsDeps {
  readonly catalog: MirrorCatalog;
  readonly connectors: ConnectorCatalog;
  readonly api: PlatformApi;
}

// Nombre de usuario de las forjas habituales (y nunca algo que cambie la ruta de la API).
const LOGIN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const PERMISSIONS: readonly PermissionView[] = ['read', 'write', 'admin'];
const message = (error: unknown) => plainText(error instanceof Error ? error.message : String(error), 300);

// Las personas con acceso a los repositorios de un espejo, plataforma por plataforma, e invitar a una persona
// en todas a la vez (con su usuario de cada plataforma, que puede ser distinto).
export class CollaboratorsUseCase implements Collaborators {
  readonly #deps: CollaboratorsDeps;

  constructor(deps: CollaboratorsDeps) {
    this.#deps = deps;
  }

  async list(input: { mirror: string }): Promise<CollaboratorsView> {
    const { api, connectors } = this.#deps;
    const labelOf = labelsFrom(connectors);
    const mirror = await this.#mirror(input.mirror);
    const platforms = await Promise.all(
      mirror.targets.map(async (t) => {
        const base = { platform: t.platform as string, label: labelOf(t.platform) };
        if (!api.canAutomate(t.platform)) return { ...base, members: [], invitations: [], error: 'Sin token para usar la API de esta plataforma.' };
        try {
          const c = await api.collaborators(t.platform, t.remote);
          return {
            ...base,
            members: c.members.map((m) => ({ login: plainText(m.login, 100), name: plainText(m.name, 200), permission: m.permission })),
            invitations: c.invitations.map((i) => ({ id: plainText(i.id, 50), login: plainText(i.login, 200), permission: i.permission })),
            error: null,
          };
        } catch (error) {
          return { ...base, members: [], invitations: [], error: message(error) };
        }
      }),
    );
    return { mirror: mirror.name, platforms };
  }

  async invite(input: { mirror: string; permission: string; people: readonly { platform: string; login: string }[] }): Promise<OutcomeView[]> {
    const { api, connectors } = this.#deps;
    const labelOf = labelsFrom(connectors);
    const mirror = await this.#mirror(input.mirror);
    const permission = this.#permission(input.permission);
    if (input.people.length === 0) throw DomainError.validation('Indica a quién invitar en al menos una plataforma.');
    const people = input.people.map((p) => ({ platform: this.#platform(mirror, p.platform), login: this.#login(p.login) }));
    if (new Set(people.map((p) => p.platform)).size !== people.length) throw DomainError.validation('Cada plataforma solo puede aparecer una vez.');
    return Promise.all(
      people.map(async (p) => {
        const label = labelOf(p.platform);
        try {
          const r = await api.addCollaborator(p.platform, mirror.remoteFor(p.platform), p.login, permission);
          return { platform: p.platform, label, result: 'ok' as const, detail: r === 'invited' ? `Invitación enviada a ${p.login}: tiene que aceptarla.` : `Acceso dado a ${p.login}.` };
        } catch (error) {
          return { platform: p.platform, label, result: 'failed' as const, detail: message(error) };
        }
      }),
    );
  }

  async remove(input: { mirror: string; platform: string; login: string }): Promise<void> {
    const mirror = await this.#mirror(input.mirror);
    const platform = this.#platform(mirror, input.platform);
    try {
      await this.#deps.api.removeCollaborator(platform, mirror.remoteFor(platform), this.#login(input.login));
    } catch (error) {
      if (error instanceof DomainError) throw error;
      throw DomainError.conflict(message(error));
    }
  }

  async cancelInvitation(input: { mirror: string; platform: string; id: string }): Promise<void> {
    const mirror = await this.#mirror(input.mirror);
    const platform = this.#platform(mirror, input.platform);
    if (!/^[0-9A-Za-z_-]{1,50}$/.test(input.id)) throw DomainError.validation('Invitación no válida.');
    try {
      await this.#deps.api.cancelInvitation(platform, mirror.remoteFor(platform), input.id);
    } catch (error) {
      throw DomainError.conflict(message(error));
    }
  }

  async #mirror(raw: string): Promise<Mirror> {
    const mirror = await this.#deps.catalog.get(mirrorName(raw));
    if (!mirror) throw DomainError.notFound(`No existe el espejo ${raw}.`);
    return mirror;
  }

  #platform(mirror: Mirror, raw: string): Platform {
    const platform = platformId(raw);
    if (!mirror.has(platform)) throw DomainError.validation(`El espejo no usa la plataforma ${platform}.`);
    if (!this.#deps.api.canAutomate(platform)) throw DomainError.validation(`Falta el token de ${labelsFrom(this.#deps.connectors)(platform)} para usar su API.`);
    return platform;
  }

  #login(raw: string): string {
    const login = raw.trim().replace(/^@/, '');
    if (!LOGIN.test(login)) throw DomainError.validation(`Nombre de usuario no válido: "${raw}".`);
    return login;
  }

  #permission(raw: string): PermissionView {
    if (!(PERMISSIONS as readonly string[]).includes(raw)) throw DomainError.validation('El permiso debe ser read, write o admin.');
    return raw as PermissionView;
  }
}
