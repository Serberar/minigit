import { DomainError } from '../../domain/errors.ts';
import { plainText } from '../../domain/values.ts';
import type { IdentityView, LocalIdentity } from '../ports/in/minigit.ts';
import type { LocalIdentityStore } from '../ports/out/local-identity.ts';

export interface LocalIdentityDeps {
  // Minigit escucha solo en este equipo: si no, nada de esto existe.
  readonly enabled: boolean;
  readonly store: LocalIdentityStore;
}

// Nombre de git: sin caracteres de control ni los que git no admite.
const NAME = /^[^\u0000-\u001f<>"\\]{1,100}$/;
const EMAIL = /^[^\s<>"\\@]{1,100}@[^\s<>"\\@]{1,100}$/;

// Con qué nombre y correo firma git tus commits en este equipo (la identidad global de git).
export class LocalIdentityUseCase implements LocalIdentity {
  readonly #deps: LocalIdentityDeps;

  constructor(deps: LocalIdentityDeps) {
    this.#deps = deps;
  }

  async get(): Promise<IdentityView> {
    this.#check();
    const i = await this.#deps.store.globalIdentity();
    return { name: plainText(i.name, 200), email: plainText(i.email, 200) };
  }

  async set(input: { name: string; email: string }): Promise<IdentityView> {
    this.#check();
    const name = input.name.trim();
    const email = input.email.trim();
    if (!NAME.test(name)) throw DomainError.validation('Indica un nombre (hasta 100 caracteres, sin < > " ni \\).');
    if (!EMAIL.test(email)) throw DomainError.validation('Indica un correo válido.');
    try {
      await this.#deps.store.setGlobalIdentity({ name, email });
    } catch (error) {
      throw DomainError.conflict(plainText(error instanceof Error ? error.message : String(error), 300));
    }
    return this.get();
  }

  #check(): void {
    if (!this.#deps.enabled) throw DomainError.notFound('Esto solo está disponible con Minigit funcionando en este equipo.');
  }
}
