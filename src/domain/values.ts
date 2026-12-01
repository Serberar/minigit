import { DomainError } from './errors.ts';

declare const brand: unique symbol;
type Brand<T, B extends string> = T & { readonly [brand]: B };

export type MirrorName = Brand<string, 'MirrorName'>;
export type BranchName = Brand<string, 'BranchName'>;
export type TagName = Brand<string, 'TagName'>;
export type CommitSha = Brand<string, 'CommitSha'>;
export type RemoteUrl = Brand<string, 'RemoteUrl'>;

// Hasta 64 caracteres: el nombre forma parte de rutas en disco, y Windows limita su longitud.
const MIRROR_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const ZERO_SHA = /^0+$/;
const FORBIDDEN_IN_BRANCH = /[\x00-\x20\x7f~^:?*\[\\]/;
const CREDENTIALS_IN_URL = /^[a-z][a-z0-9+.-]*:\/\/[^/@]*:[^/@]*@/i;
// Caracteres que no se ven o cambian cómo se ve el texto: controles C1, marcas y controles bidireccionales,
// espacios de ancho cero y separadores de línea Unicode. Git los admite en nombres de rama, pero permitirían
// que un nombre se mostrara distinto de lo que es (en la web o en la terminal).
const DECEPTIVE = /[\u0080-\u009f\u061c\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/;

// Nombres reservados por Windows para archivos y carpetas (también con extensión, como con.git).
const RESERVED_NAMES = /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/;

// Los nombres se guardan en minúsculas: "Demo" y "demo" son el mismo espejo, como en los sistemas de
// archivos que no distinguen mayúsculas.
export function mirrorName(raw: string): MirrorName {
  const value = raw.trim().toLowerCase();
  if (!MIRROR_NAME.test(value) || value.endsWith('.git') || value.endsWith('.')) {
    throw DomainError.validation(
      `Nombre no válido: "${raw}". Usa letras, números, punto, guion o guion bajo (máximo 64) y no termines en .git.`,
    );
  }
  if (RESERVED_NAMES.test(value)) throw DomainError.validation(`"${raw}" es un nombre reservado del sistema.`);
  return value as MirrorName;
}

// Reglas de `git check-ref-format` para nombres de rama.
export function branchName(raw: string): BranchName {
  return refName(raw, 'rama') as BranchName;
}

// Las etiquetas siguen las mismas reglas que las ramas.
export function tagName(raw: string): TagName {
  return refName(raw, 'etiqueta') as TagName;
}

function refName(raw: string, what: 'rama' | 'etiqueta'): string {
  const invalid =
    raw.length === 0 ||
    raw.length > 255 ||
    raw === '@' ||
    FORBIDDEN_IN_BRANCH.test(raw) ||
    raw.startsWith('-') ||
    raw.startsWith('/') ||
    raw.endsWith('/') ||
    raw.endsWith('.') ||
    raw.endsWith('.lock') ||
    raw.includes('..') ||
    raw.includes('//') ||
    raw.includes('@{') ||
    raw.split('/').some((part) => part.startsWith('.') || part.endsWith('.lock'));
  if (invalid) throw DomainError.validation(`Nombre de ${what} no válido: "${raw}".`);
  if (DECEPTIVE.test(raw)) {
    throw DomainError.validation(`El nombre de la ${what} tiene caracteres invisibles o de control que Minigit no admite.`);
  }
  return raw;
}

export function commitSha(raw: string): CommitSha {
  const value = raw.trim().toLowerCase();
  if (!SHA.test(value) || ZERO_SHA.test(value)) {
    throw DomainError.validation(`Commit no válido: "${raw}". Se espera el hash completo.`);
  }
  return value as CommitSha;
}

export function remoteUrl(raw: string): RemoteUrl {
  const value = raw.trim();
  if (value.length === 0) throw DomainError.validation('Falta la dirección del repositorio remoto.');
  if (value.length > 2048 || /[\x00-\x1f\x7f]/.test(value) || value.startsWith('-')) {
    throw DomainError.validation(`Dirección de repositorio no válida: "${raw}".`);
  }
  if (DECEPTIVE.test(value)) {
    throw DomainError.validation('La dirección del repositorio tiene caracteres invisibles o de control.');
  }
  if (CREDENTIALS_IN_URL.test(value)) {
    throw DomainError.validation(
      'No pongas usuario ni token en la dirección del repositorio: los tokens van en variables de entorno.',
    );
  }
  return value as RemoteUrl;
}

export function shortSha(sha: string): string {
  return sha.slice(0, 7);
}

// Secuencias de escape de terminal (CSI y OSC) y caracteres de control, salvo el salto de línea.
const TERMINAL_ESCAPES = /\x1b\[[0-?]*[ -\/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?|\x1b[@-_]?/g;
const CONTROL_CHARS = /[\x00-\x09\x0b-\x1f\x7f-\x9f]/g;
export const PLAIN_TEXT_LIMIT = 2000;

// Texto que viene de fuera (por ejemplo, mensajes de una plataforma) convertido en texto plano y acotado.
// Una plataforma maliciosa no puede así colar órdenes a la terminal del usuario.
export function plainText(raw: string, limit = PLAIN_TEXT_LIMIT): string {
  const text = raw.replace(/\r\n?/g, '\n').replace(TERMINAL_ESCAPES, '').replace(CONTROL_CHARS, '');
  return text.length > limit ? `${text.slice(0, limit)}…` : text;
}

// El mensaje de un error cualquiera (de una plataforma, de git...) como texto plano y acotado.
export function errorText(error: unknown, limit = 300): string {
  return plainText(error instanceof Error ? error.message : String(error), limit);
}

// Identidad de un repositorio remoto, para saber si dos direcciones son el mismo: sin protocolo ni usuario,
// sin barra final ni ".git", y sin distinguir mayúsculas (las forjas no las distinguen en las rutas).
// Así https://host/u/r.git, https://host/u/r/ y git@host:u/r son el mismo repositorio.
export function repositoryKey(remote: string): string {
  const value = remote.trim();
  const scp = /^[^@/\s]+@([^:/\s]+):(.+)$/.exec(value);
  let host = '';
  let route = value;
  if (scp) {
    host = scp[1] ?? '';
    route = scp[2] ?? '';
  } else {
    try {
      const url = new URL(value);
      host = url.hostname;
      route = url.pathname;
    } catch {
      // Una ruta local u otra forma: se compara tal cual.
    }
  }
  route = route.replace(/^\/+/, '').replace(/\/+$/, '').replace(/\.git$/i, '');
  return `${host}/${route}`.toLowerCase();
}
