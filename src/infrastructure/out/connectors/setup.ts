import type { ConnectorSetup, SetupAccount, SetupFamily } from '../../../application/ports/out/connector-setup.ts';
import { accountId } from './accounts.ts';
import { builtInConnectors, type ConnectorRegistry } from './connector-registry.ts';
import type { PlatformConnector } from './platform-connector.ts';

// Lo que pide cada plataforma para configurar una cuenta desde la interfaz. Son las mismas variables que en
// un servidor (GITHUB_TOKEN, GITHUB_TOKEN_TRABAJO...), pero guardadas cifradas en este equipo.
export interface SetupFamilyDescriptor extends SetupFamily {
  readonly prefix: string;
}

export const SETUP_FAMILIES: readonly SetupFamilyDescriptor[] = [
  {
    id: 'github',
    label: 'GitHub',
    prefix: 'GITHUB',
    help: 'Un token de acceso con permiso de escritura en el contenido de los repositorios (y en su administración, para crear repositorios, webhooks y colaboradores). Para subir claves SSH, el permiso de claves públicas.',
    fields: [
      { key: 'TOKEN', label: 'Token', kind: 'secret', required: true, placeholder: 'ghp_… o github_pat_…', help: '' },
      { key: 'URL', label: 'Servidor', kind: 'url', required: false, placeholder: 'https://github.com', help: 'Solo para GitHub Enterprise Server. Vacío: github.com.' },
    ],
  },
  {
    id: 'gitlab',
    label: 'GitLab',
    prefix: 'GITLAB',
    help: 'Un token de acceso personal con el permiso api.',
    fields: [
      { key: 'TOKEN', label: 'Token', kind: 'secret', required: true, placeholder: 'glpat-…', help: '' },
      { key: 'URL', label: 'Servidor', kind: 'url', required: false, placeholder: 'https://gitlab.com', help: 'Solo si es una instancia propia. Vacío: gitlab.com.' },
    ],
  },
  {
    id: 'forgejo',
    label: 'Forgejo',
    prefix: 'FORGEJO',
    help: 'Tu usuario y un token de acceso con permiso de escritura en repositorios (Codeberg u otra instancia de Forgejo).',
    fields: [
      { key: 'USER', label: 'Usuario', kind: 'text', required: true, placeholder: 'tu-usuario', help: '' },
      { key: 'TOKEN', label: 'Token', kind: 'secret', required: true, placeholder: '', help: '' },
      { key: 'URL', label: 'Servidor', kind: 'url', required: false, placeholder: 'https://codeberg.org', help: 'Solo si no es Codeberg.' },
    ],
  },
];

// Donde se guardan las credenciales (cifradas). Lo da la raíz: este adaptador no sabe cómo se cifran.
export interface CredentialStore {
  read(): Promise<Record<string, string>>;
  write(values: Readonly<Record<string, string>>): Promise<void>;
  protection(): Promise<string | null>;
}

const SUFFIX = /^[A-Z0-9]{1,20}$/;

// Cuentas configuradas desde la interfaz. Al guardar, crea los conectores con las variables del entorno más
// las guardadas (estas mandan) y, solo si se pueden crear, guarda y los pone en marcha en el registro.
export class StoredConnectorSetup implements ConnectorSetup {
  readonly #store: CredentialStore;
  readonly #registry: ConnectorRegistry;
  readonly #env: NodeJS.ProcessEnv;
  readonly #build: (env: NodeJS.ProcessEnv) => PlatformConnector[];
  #values: Record<string, string>;
  #problem: string | null;
  #queue: Promise<unknown> = Promise.resolve();

  private constructor(options: { store: CredentialStore; registry: ConnectorRegistry; env: NodeJS.ProcessEnv; build: (env: NodeJS.ProcessEnv) => PlatformConnector[]; values: Record<string, string>; problem: string | null }) {
    this.#store = options.store;
    this.#registry = options.registry;
    this.#env = options.env;
    this.#build = options.build;
    this.#values = options.values;
    this.#problem = options.problem;
  }

  // Lee lo guardado y crea los conectores. Si lo guardado no se puede leer o no vale, arranca solo con el
  // entorno y lo dice en problem(): Minigit nunca deja de arrancar por esto.
  static async open(options: { store: CredentialStore; env: NodeJS.ProcessEnv; build?: (env: NodeJS.ProcessEnv) => PlatformConnector[] }): Promise<{ setup: (registry: ConnectorRegistry) => StoredConnectorSetup; connectors: PlatformConnector[] }> {
    const build = options.build ?? builtInConnectors;
    let values: Record<string, string> = {};
    let problem: string | null = null;
    try {
      values = await options.store.read();
    } catch (error) {
      problem = error instanceof Error ? error.message : String(error);
    }
    let connectors: PlatformConnector[];
    try {
      connectors = build({ ...options.env, ...values });
    } catch (error) {
      problem = `Las credenciales guardadas no valen (${error instanceof Error ? error.message : String(error)}): revísalas.`;
      values = {};
      connectors = build(options.env);
    }
    return { connectors, setup: (registry) => new StoredConnectorSetup({ store: options.store, registry, env: options.env, build, values, problem }) };
  }

  enabled(): boolean {
    return true;
  }

  protection(): Promise<string | null> {
    return this.#store.protection();
  }

  problem(): string | null {
    return this.#problem;
  }

  families(): readonly SetupFamily[] {
    return SETUP_FAMILIES.map(({ prefix: _prefix, ...family }) => family);
  }

  async accounts(): Promise<SetupAccount[]> {
    const found = new Map<string, { family: SetupFamilyDescriptor; suffix: string | null; values: Record<string, string>; secretsSet: string[] }>();
    for (const [key, value] of Object.entries(this.#values)) {
      for (const family of SETUP_FAMILIES) {
        for (const field of family.fields) {
          const base = `${family.prefix}_${field.key}`;
          let suffix: string | null;
          if (key === base) suffix = null;
          else if (key.startsWith(`${base}_`) && SUFFIX.test(key.slice(base.length + 1))) suffix = key.slice(base.length + 1);
          else continue;
          const id = `${family.id}/${suffix ?? ''}`;
          const entry = found.get(id) ?? { family, suffix, values: {}, secretsSet: [] };
          if (field.kind === 'secret') entry.secretsSet.push(field.key);
          else entry.values[field.key] = value;
          found.set(id, entry);
        }
      }
    }
    return [...found.values()]
      .map((e) => ({ family: e.family.id, account: e.suffix?.toLowerCase() ?? null, connector: accountId(e.family.id, e.suffix), values: e.values, secretsSet: e.secretsSet }))
      .sort((a, b) => a.connector.localeCompare(b.connector));
  }

  save(family: string, account: string | null, values: Readonly<Record<string, string>>): Promise<string> {
    return this.#serial(async () => {
      const f = this.#family(family);
      const suffix = this.#suffix(account);
      const next = { ...this.#values };
      for (const [key, value] of Object.entries(values)) {
        if (!f.fields.some((field) => field.key === key)) throw new Error(`${f.label} no tiene el campo ${key}.`);
        const name = `${f.prefix}_${key}${suffix ? `_${suffix}` : ''}`;
        if (value === '') delete next[name];
        else next[name] = value;
      }
      await this.#apply(next);
      return accountId(f.id, suffix);
    });
  }

  remove(family: string, account: string | null): Promise<void> {
    return this.#serial(async () => {
      const f = this.#family(family);
      const suffix = this.#suffix(account);
      const next = { ...this.#values };
      for (const field of f.fields) delete next[`${f.prefix}_${field.key}${suffix ? `_${suffix}` : ''}`];
      await this.#apply(next);
    });
  }

  // Solo se guarda si los conectores se pueden crear con los valores nuevos; así nunca queda nada a medias.
  async #apply(next: Record<string, string>): Promise<void> {
    const connectors = this.#build({ ...this.#env, ...next });
    await this.#store.write(next);
    this.#registry.replace(connectors);
    this.#values = next;
    this.#problem = null;
  }

  #serial<T>(work: () => Promise<T>): Promise<T> {
    const run = this.#queue.then(work, work);
    this.#queue = run.catch(() => undefined);
    return run;
  }

  #family(id: string): SetupFamilyDescriptor {
    const f = SETUP_FAMILIES.find((x) => x.id === id);
    if (!f) throw new Error(`No hay una plataforma ${id}.`);
    return f;
  }

  #suffix(account: string | null): string | null {
    if (account === null) return null;
    const suffix = account.toUpperCase();
    if (!SUFFIX.test(suffix)) throw new Error(`Nombre de cuenta no válido: ${account}.`);
    return suffix;
  }
}

// En un servidor las cuentas vienen del entorno: no se configuran desde la interfaz.
export class EnvironmentConnectorSetup implements ConnectorSetup {
  enabled(): boolean {
    return false;
  }
  async protection(): Promise<string | null> {
    return null;
  }
  problem(): string | null {
    return null;
  }
  families(): readonly SetupFamily[] {
    return [];
  }
  async accounts(): Promise<SetupAccount[]> {
    return [];
  }
  async save(): Promise<string> {
    throw new Error('Las cuentas se configuran con variables de entorno.');
  }
  async remove(): Promise<void> {
    throw new Error('Las cuentas se configuran con variables de entorno.');
  }
}
