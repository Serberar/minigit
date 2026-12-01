import path from 'node:path';
import type { PlatformConnector } from '../../src/infrastructure/out/connectors/platform-connector.ts';

// Conector solo para pruebas: la "plataforma" es una carpeta local. Nunca se registra en producción.
export class LocalConnector implements PlatformConnector {
  readonly id: string;
  readonly label: string;
  readonly urlExample = '/ruta/al/repo.git';
  readonly configured = true;
  readonly secrets: readonly string[] = [];
  readonly api = null;

  constructor(id: string, label: string) {
    this.id = id;
    this.label = label;
  }

  accepts(remote: string): boolean {
    return path.isAbsolute(remote);
  }

  authHeader(): string | null {
    return null;
  }

}

