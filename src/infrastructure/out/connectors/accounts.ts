// Varias cuentas de una misma plataforma. La cuenta principal usa las variables de siempre (GITHUB_TOKEN...);
// cada cuenta más se define con las mismas variables terminadas en _<NOMBRE> (GITHUB_TOKEN_TRABAJO...).
// Su conector se llama <plataforma>-<nombre> (github-trabajo) y se muestra como "GitHub (trabajo)".

// Nombre de una cuenta extra: una palabra en mayúsculas y números (sin "_", para que no haya ambigüedad).
const ACCOUNT = /^[A-Z0-9]{1,20}$/;

// Cuentas definidas para una plataforma: null es la principal (siempre existe). Una cuenta extra existe si
// alguna de las variables que la definen (`defining`, por ejemplo TOKEN o URL) lleva su nombre.
export function accountsIn(env: NodeJS.ProcessEnv, prefix: string, defining: readonly string[]): (string | null)[] {
  const extra = new Set<string>();
  for (const key of Object.keys(env)) {
    for (const name of defining) {
      const start = `${prefix}_${name}_`;
      if (!key.startsWith(start) || !env[key]?.trim()) continue;
      const account = key.slice(start.length);
      if (ACCOUNT.test(account)) extra.add(account);
    }
  }
  return [null, ...[...extra].sort()];
}

// Lee las variables de una cuenta: GITHUB_TOKEN para la principal, GITHUB_TOKEN_TRABAJO para "TRABAJO".
export function accountEnv(env: NodeJS.ProcessEnv, prefix: string, account: string | null): (name: string) => string | undefined {
  return (name) => env[account === null ? `${prefix}_${name}` : `${prefix}_${name}_${account}`];
}

export function accountId(base: string, account: string | null): string {
  return account === null ? base : `${base}-${account.toLowerCase()}`;
}

export function accountLabel(label: string, account: string | null): string {
  return account === null ? label : `${label} (${account.toLowerCase()})`;
}
