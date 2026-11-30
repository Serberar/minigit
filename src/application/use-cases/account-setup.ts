import { DomainError } from '../../domain/errors.ts';
import { plainText } from '../../domain/values.ts';
import type { AccountSetup, AccountSetupView } from '../ports/in/minigit.ts';
import type { ConnectorSetup, SetupFamily } from '../ports/out/connector-setup.ts';
import type { MirrorCatalog } from '../ports/out/mirror-catalog.ts';
import type { PlatformApi } from '../ports/out/platform-api.ts';

export interface AccountSetupDeps {
  readonly setup: ConnectorSetup;
  readonly catalog: MirrorCatalog;
  readonly api: PlatformApi;
}

// Nombre de una cuenta extra (la principal no lleva nombre).
const ACCOUNT = /^[a-z0-9]{1,20}$/i;
const message = (error: unknown) => plainText(error instanceof Error ? error.message : String(error), 300);

// Las cuentas de cada plataforma y sus credenciales, configuradas desde la interfaz (app de escritorio). Al
// guardar se comprueba la cuenta con la plataforma; no se puede quitar una cuenta que usan los espejos.
export class AccountSetupUseCase implements AccountSetup {
  readonly #deps: AccountSetupDeps;

  constructor(deps: AccountSetupDeps) {
    this.#deps = deps;
  }

  async get(): Promise<AccountSetupView> {
    this.#check();
    const { setup } = this.#deps;
    let accounts: Awaited<ReturnType<ConnectorSetup['accounts']>> = [];
    let problem = setup.problem();
    try {
      accounts = await setup.accounts();
    } catch (error) {
      problem ??= message(error);
    }
    return { protection: await setup.protection().catch(() => null), problem, families: setup.families(), accounts };
  }

  async save(input: { family: string; account: string; values: Readonly<Record<string, unknown>> }): Promise<{ connector: string; check: { ok: boolean; message: string } }> {
    this.#check();
    const family = this.#family(input.family);
    const account = this.#account(input.account);
    const blocked = this.#deps.setup.blocked();
    if (blocked) throw DomainError.conflict(plainText(blocked, 500));
    const current = (await this.#deps.setup.accounts()).find((a) => a.family === family.id && a.account === account);
    const values: Record<string, string> = {};
    for (const [key, raw] of Object.entries(input.values)) {
      const field = family.fields.find((f) => f.key === key);
      if (!field) throw DomainError.validation(`${family.label} no tiene el campo ${key}.`);
      if (typeof raw !== 'string') throw DomainError.validation(`${field.label}: tiene que ser texto.`);
      const value = raw.trim();
      if (value.length > 2000 || /[\u0000-\u001f\u007f]/.test(value)) throw DomainError.validation(`${field.label}: valor no válido.`);
      if (field.kind === 'secret' && /\s/.test(value)) throw DomainError.validation(`${field.label}: un token no lleva espacios.`);
      if (field.kind === 'url' && value && !isHttpUrl(value)) throw DomainError.validation(`${field.label}: tiene que ser una dirección https://…`);
      values[key] = value;
    }
    for (const field of family.fields.filter((f) => f.required)) {
      const given = values[field.key];
      const already = field.kind === 'secret' ? current?.secretsSet.includes(field.key) : Boolean(current?.values[field.key]);
      if (given === '' || (given === undefined && !already)) throw DomainError.validation(`Falta ${field.label}.`);
    }
    // Los espejos que ya usan esta cuenta tienen que seguir funcionando con los valores nuevos.
    const id = current?.connector ?? (account === null ? family.id : null);
    const keep = id ? (await this.#deps.catalog.list()).flatMap((m) => m.targets.filter((t) => t.platform === id).map((t) => t.remote)) : [];
    let connector: string;
    try {
      connector = await this.#deps.setup.save(family.id, account, values, keep);
    } catch (error) {
      // Si mientras tanto se supo que lo guardado no se puede leer, es un conflicto; lo demás, datos no válidos.
      if (this.#deps.setup.blocked()) throw DomainError.conflict(message(error));
      throw DomainError.validation(message(error));
    }
    // Se comprueba con la plataforma: lo guardado se queda aunque falle (puede que no haya red).
    const { api } = this.#deps;
    if (!api.canAutomate(connector)) return { connector, check: { ok: false, message: 'Guardado, pero sin token no se puede comprobar la cuenta.' } };
    try {
      const who = await api.account(connector);
      return { connector, check: { ok: true, message: `Conectado como ${plainText(who.login, 100)}.` } };
    } catch (error) {
      return { connector, check: { ok: false, message: `Guardado, pero la plataforma no lo acepta: ${message(error)}` } };
    }
  }

  async remove(input: { family: string; account: string }): Promise<AccountSetupView> {
    this.#check();
    const family = this.#family(input.family);
    const account = this.#account(input.account);
    const existing = (await this.#deps.setup.accounts()).find((a) => a.family === family.id && a.account === account);
    if (!existing) throw DomainError.notFound('Esa cuenta no está configurada aquí.');
    const blocked = this.#deps.setup.blocked();
    if (blocked) throw DomainError.conflict(plainText(blocked, 500));
    const users = (await this.#deps.catalog.list()).filter((m) => m.targets.some((t) => t.platform === existing.connector)).map((m) => m.name);
    if (users.length) throw DomainError.conflict(`La usan los espejos ${users.join(', ')}: quítala de ellos antes.`);
    try {
      await this.#deps.setup.remove(family.id, account);
    } catch (error) {
      throw DomainError.conflict(message(error));
    }
    return this.get();
  }

  async reset(): Promise<AccountSetupView> {
    this.#check();
    try {
      await this.#deps.setup.reset();
    } catch (error) {
      throw DomainError.conflict(message(error));
    }
    return this.get();
  }

  #family(id: string): SetupFamily {
    const family = this.#deps.setup.families().find((f) => f.id === id);
    if (!family) throw DomainError.notFound(`No hay una plataforma ${id}.`);
    return family;
  }

  #account(raw: string): string | null {
    const name = raw.trim();
    if (!name) return null;
    if (!ACCOUNT.test(name)) throw DomainError.validation('El nombre de la cuenta solo puede llevar letras sin acentos y números (hasta 20).');
    return name.toLowerCase();
  }

  #check(): void {
    if (!this.#deps.setup.enabled()) throw DomainError.notFound('Las cuentas se configuran con variables de entorno en esta instalación.');
  }
}

function isHttpUrl(value: string): boolean {
  try {
    const u = new URL(value);
    return (u.protocol === 'https:' || u.protocol === 'http:') && !u.username && !u.password && !u.search && !u.hash;
  } catch {
    return false;
  }
}
