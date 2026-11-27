import { DomainError } from './errors.ts';

declare const brand: unique symbol;

// Identificador del conector de una plataforma (por ejemplo, el de un servicio git).
// El dominio no sabe qué plataformas existen: eso lo deciden los conectores que se registren.
export type Platform = string & { readonly [brand]: 'Platform' };

const PLATFORM_ID = /^[a-z][a-z0-9-]{0,31}$/;

export function platformId(raw: string): Platform {
  const value = raw.trim();
  if (!PLATFORM_ID.test(value)) throw DomainError.validation(`Identificador de plataforma no válido: "${raw}".`);
  return value as Platform;
}
