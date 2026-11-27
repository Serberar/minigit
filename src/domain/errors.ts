export type ErrorKind = 'validation' | 'not_found' | 'conflict' | 'unauthorized';

// Error de negocio. Los adaptadores de entrada lo traducen por su `kind`, sin conocer esta clase.
export class DomainError extends Error {
  readonly kind: ErrorKind;

  constructor(kind: ErrorKind, message: string) {
    super(message);
    this.name = 'DomainError';
    this.kind = kind;
  }

  static validation(message: string): DomainError {
    return new DomainError('validation', message);
  }

  static notFound(message: string): DomainError {
    return new DomainError('not_found', message);
  }

  static unauthorized(message: string): DomainError {
    return new DomainError('unauthorized', message);
  }

  static conflict(message: string): DomainError {
    return new DomainError('conflict', message);
  }
}
