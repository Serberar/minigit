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
    help: 'Un token clásico (sirve para todos tus repositorios, también los de organizaciones y en los que colaboras).',
    defaultHost: 'github.com',
    // Página del token clásico. GitHub solo documenta rellenarla desde el enlace para los tokens de grano fino:
    // aquí se dice qué marcar.
    tokenPage: 'https://{host}/settings/tokens/new',
    tokenSteps: [
      'En "Note" escribe Minigit y elige una caducidad ("Expiration").',
      'Marca las casillas "repo" y "workflow". Si quieres subir claves SSH desde Minigit, marca también "admin:public_key".',
      'Pulsa "Generate token" (abajo del todo) y copia el token: empieza por ghp_ y solo se ve esta vez.',
    ],
    fields: [
      { key: 'TOKEN', label: 'Token', kind: 'secret', required: true, placeholder: 'ghp_… o github_pat_…', help: '' },
      { key: 'URL', label: 'Servidor', kind: 'url', required: false, placeholder: 'https://github.com', help: 'Solo para GitHub Enterprise Server. Vacío: github.com.' },
    ],
  },
  {
    id: 'gitlab',
    label: 'GitLab',
    prefix: 'GITLAB',
    help: 'Un token de acceso personal.',
    defaultHost: 'gitlab.com',
    // GitLab documenta rellenar el nombre y los permisos desde el enlace.
    tokenPage: 'https://{host}/-/user_settings/personal_access_tokens?name=Minigit&description=Minigit&scopes=api,write_repository',
    tokenSteps: [
      'El nombre (Minigit) y los permisos "api" y "write_repository" ya vienen puestos.',
      'Elige una fecha de caducidad ("Expiration date").',
      'Pulsa "Create token" y copia el token: empieza por glpat- y solo se ve esta vez.',
    ],
    fields: [
      { key: 'TOKEN', label: 'Token', kind: 'secret', required: true, placeholder: 'glpat-…', help: '' },
      { key: 'URL', label: 'Servidor', kind: 'url', required: false, placeholder: 'https://gitlab.com', help: 'Solo si es una instancia propia. Vacío: gitlab.com.' },
    ],
  },
  {
    id: 'forgejo',
    label: 'Forgejo',
    prefix: 'FORGEJO',
    help: 'Tu usuario y un token de acceso (Codeberg u otro servidor Forgejo).',
    defaultHost: 'codeberg.org',
    tokenPage: 'https://{host}/user/settings/applications',
    tokenSteps: [
      'En "Generar nuevo token" ("Generate new token") pon el nombre Minigit.',
      'En el acceso a repositorios elige "Todos" y da lectura y escritura a "repository", "issue" y "user", y lectura a "organization".',
      'Pulsa "Generar token" y copia el token: solo se ve esta vez.',
    ],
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
  reset(): Promise<void>;
}

const SUFFIX = /^[A-Z0-9]{1,20}$/;
const text = (error: unknown) => (error instanceof Error ? error.message : String(error));

// Lee lo guardado con unos pocos reintentos: al iniciar sesión, el almacén del sistema (o PowerShell) puede
// tardar o fallar una vez sin que lo guardado esté mal.
async function readWithRetries(store: CredentialStore, attempts: number, delayMs: number): Promise<Record<string, string>> {
  for (let i = 1; ; i++) {
    try {
      return await store.read();
    } catch (error) {
      if (i >= attempts) throw error;
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }
}

// Cuentas configuradas desde la interfaz. Al guardar, crea los conectores con las variables del entorno más
// las guardadas (estas mandan) y, solo si se pueden crear, guarda y los pone en marcha en el registro.
// Si lo guardado no se pudo leer, no deja guardar encima (se perdería): primero se vuelve a intentar leer y,
// si sigue sin poderse, hay que empezar de nuevo a propósito (reset).
export class StoredConnectorSetup implements ConnectorSetup {
  readonly #store: CredentialStore;
  readonly #registry: ConnectorRegistry;
  readonly #env: NodeJS.ProcessEnv;
  readonly #build: (env: NodeJS.ProcessEnv) => PlatformConnector[];
  #values: Record<string, string>;
  #problem: string | null;
  #unreadable: boolean;
  #queue: Promise<unknown> = Promise.resolve();

  private constructor(options: {
    store: CredentialStore;
    registry: ConnectorRegistry;
    env: NodeJS.ProcessEnv;
    build: (env: NodeJS.ProcessEnv) => PlatformConnector[];
    values: Record<string, string>;
    problem: string | null;
    unreadable: boolean;
  }) {
    this.#store = options.store;
    this.#registry = options.registry;
    this.#env = options.env;
    this.#build = options.build;
    this.#values = options.values;
    this.#problem = options.problem;
    this.#unreadable = options.unreadable;
  }

  // Lee lo guardado y crea los conectores. Si lo guardado no se puede leer o no vale, arranca solo con el
  // entorno y lo dice en problem(): Minigit nunca deja de arrancar por esto.
  static async open(options: {
    store: CredentialStore;
    env: NodeJS.ProcessEnv;
    build?: (env: NodeJS.ProcessEnv) => PlatformConnector[];
    attempts?: number;
    retryDelayMs?: number;
  }): Promise<{ setup: (registry: ConnectorRegistry) => StoredConnectorSetup; connectors: PlatformConnector[] }> {
    const build = options.build ?? builtInConnectors;
    let values: Record<string, string> = {};
    let problem: string | null = null;
    let unreadable = false;
    try {
      values = await readWithRetries(options.store, options.attempts ?? 3, options.retryDelayMs ?? 1500);
    } catch (error) {
      problem = text(error);
      unreadable = true;
    }
    let connectors: PlatformConnector[];
    try {
      connectors = build({ ...options.env, ...values });
    } catch (error) {
      // Se pueden leer pero no valen (por ejemplo, una dirección mal escrita): se pueden corregir encima.
      problem = `Las credenciales guardadas no valen (${text(error)}): revísalas.`;
      connectors = build(options.env);
    }
    return { connectors, setup: (registry) => new StoredConnectorSetup({ store: options.store, registry, env: options.env, build, values, problem, unreadable }) };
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

  blocked(): string | null {
    return this.#unreadable ? `No se pudieron leer las credenciales guardadas (${this.#problem ?? 'error desconocido'}). Guardar ahora las borraría: vuelve a abrir Minigit para reintentarlo o empieza de nuevo.` : null;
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

  save(family: string, account: string | null, values: Readonly<Record<string, string>>, keep: readonly string[]): Promise<string> {
    return this.#serial(async () => {
      await this.#ensureReadable();
      const f = this.#family(family);
      const suffix = this.#suffix(account);
      const next = { ...this.#values };
      for (const [key, value] of Object.entries(values)) {
        if (!f.fields.some((field) => field.key === key)) throw new Error(`${f.label} no tiene el campo ${key}.`);
        const name = `${f.prefix}_${key}${suffix ? `_${suffix}` : ''}`;
        if (value === '') delete next[name];
        else next[name] = value;
      }
      const id = accountId(f.id, suffix);
      await this.#apply(next, (connectors) => {
        const connector = connectors.find((c) => c.id === id);
        const lost = keep.filter((remote) => !connector?.accepts(remote));
        if (lost.length) throw new Error(`Con ese servidor, los espejos que usan esta cuenta dejarían de funcionar (${lost.slice(0, 3).join(', ')}).`);
      });
      return id;
    });
  }

  remove(family: string, account: string | null): Promise<void> {
    return this.#serial(async () => {
      await this.#ensureReadable();
      const f = this.#family(family);
      const suffix = this.#suffix(account);
      const next = { ...this.#values };
      for (const field of f.fields) delete next[`${f.prefix}_${field.key}${suffix ? `_${suffix}` : ''}`];
      await this.#apply(next);
    });
  }

  reset(): Promise<void> {
    return this.#serial(async () => {
      await this.#store.reset();
      this.#unreadable = false;
      this.#problem = null;
      this.#values = {};
      this.#registry.replace(this.#build(this.#env));
    });
  }

  // Si lo guardado no se pudo leer al arrancar, se vuelve a intentar; si se puede, se usa desde ya.
  async #ensureReadable(): Promise<void> {
    if (!this.#unreadable) return;
    let values: Record<string, string>;
    try {
      values = await this.#store.read();
    } catch (error) {
      this.#problem = text(error);
      throw new Error(this.blocked()!);
    }
    this.#unreadable = false;
    this.#problem = null;
    this.#values = values;
    try {
      this.#registry.replace(this.#build({ ...this.#env, ...values }));
    } catch (error) {
      this.#problem = `Las credenciales guardadas no valen (${text(error)}): revísalas.`;
    }
  }

  // Solo se guarda si los conectores se pueden crear con los valores nuevos (y pasan `check`); así nunca
  // queda nada a medias.
  async #apply(next: Record<string, string>, check?: (connectors: PlatformConnector[]) => void): Promise<void> {
    const connectors = this.#build({ ...this.#env, ...next });
    check?.(connectors);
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
  blocked(): string | null {
    return null;
  }
  async reset(): Promise<void> {
    throw new Error('Las cuentas se configuran con variables de entorno.');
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
