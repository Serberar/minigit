// Credenciales de las cuentas de cada plataforma, cuando se configuran desde la interfaz (app de escritorio).
// Lo que pide cada plataforma lo describe su conector: la aplicación no conoce ninguna.

export interface SetupField {
  readonly key: string;
  readonly label: string;
  // secret: un token (nunca se devuelve, solo si está puesto); url: dirección https; text: lo demás.
  readonly kind: 'secret' | 'url' | 'text';
  readonly required: boolean;
  readonly placeholder: string;
  readonly help: string;
}

export interface SetupFamily {
  readonly id: string;
  readonly label: string;
  readonly help: string;
  // Servidor por defecto (sin "https://"), y la página donde se crea el token: {host} se cambia por el
  // servidor de la cuenta.
  readonly defaultHost: string;
  readonly tokenPage: string;
  // Qué hacer en esa página, paso a paso.
  readonly tokenSteps: readonly string[];
  readonly fields: readonly SetupField[];
}

export interface SetupAccount {
  readonly family: string;
  // null: la cuenta principal de la plataforma.
  readonly account: string | null;
  // Id del conector que resulta (el que usan los espejos).
  readonly connector: string;
  // Valores que no son secretos.
  readonly values: Readonly<Record<string, string>>;
  // Qué secretos están puestos.
  readonly secretsSet: readonly string[];
}

export interface ConnectorSetup {
  // Si las credenciales se pueden configurar desde la interfaz.
  enabled(): boolean;
  // Cómo se guardan (por ejemplo, el almacén del sistema), o null si aún no hay nada guardado.
  protection(): Promise<string | null>;
  // Un problema al leer lo guardado (por ejemplo, la clave ya no está), o null.
  problem(): string | null;
  // Por qué no se puede guardar ahora (lo guardado no se pudo leer: guardar encima lo perdería), o null.
  blocked(): string | null;
  // Borra todo lo guardado y sigue solo con el entorno.
  reset(): Promise<void>;
  families(): readonly SetupFamily[];
  accounts(): Promise<SetupAccount[]>;
  // Cambia los valores dados ("" quita uno; los que no vienen se quedan) y aplica los conectores al momento.
  // El conector resultante tiene que seguir aceptando las direcciones de `keep` (las de los espejos que lo
  // usan). Devuelve el id del conector. Lanza un error con el motivo si con esos valores no se puede.
  // El conector de la cuenta principal de una plataforma tiene el id de la plataforma.
  save(family: string, account: string | null, values: Readonly<Record<string, string>>, keep: readonly string[]): Promise<string>;
  remove(family: string, account: string | null): Promise<void>;
}
