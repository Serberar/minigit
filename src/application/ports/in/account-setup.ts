// Añadir, cambiar o quitar las cuentas (sus tokens), desde la app de escritorio.

export interface AccountSetupView {
  // Cómo se guardan las credenciales (null si aún no hay ninguna).
  readonly protection: string | null;
  // Un problema al leer las guardadas, o null.
  readonly problem: string | null;
  readonly families: readonly {
    readonly id: string;
    readonly label: string;
    readonly help: string;
    readonly defaultHost: string;
    readonly tokenPage: string;
    readonly tokenSteps: readonly string[];
    readonly fields: readonly { readonly key: string; readonly label: string; readonly kind: 'secret' | 'url' | 'text'; readonly required: boolean; readonly placeholder: string; readonly help: string }[];
  }[];
  readonly accounts: readonly {
    readonly family: string;
    readonly account: string | null;
    readonly connector: string;
    readonly values: Readonly<Record<string, string>>;
    readonly secretsSet: readonly string[];
  }[];
}

// Las cuentas de cada plataforma, configuradas desde la interfaz (solo en la app de escritorio).
export interface AccountSetup {
  get(): Promise<AccountSetupView>;
  // account "" es la principal. Los valores que no vienen se quedan; "" quita uno. Comprueba la cuenta al guardar.
  save(input: { family: string; account: string; values: Readonly<Record<string, unknown>> }): Promise<{ connector: string; check: { ok: boolean; message: string } }>;
  remove(input: { family: string; account: string }): Promise<AccountSetupView>;
  // Borra todas las credenciales guardadas (cuando no se pueden leer y hay que empezar de nuevo).
  reset(): Promise<AccountSetupView>;
}
