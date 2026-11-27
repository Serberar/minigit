import path from 'node:path';
import type { WebhookEvent, WebhookRequest } from '../../src/application/ports/out/connector-catalog.ts';
import type { PlatformConnector } from '../../src/infrastructure/out/connectors/platform-connector.ts';
import { hmacHex, pushEvent, safeEqual } from '../../src/infrastructure/out/connectors/webhooks.ts';

// Conector solo para pruebas: la "plataforma" es una carpeta local. Nunca se registra en producción.
// Sus avisos se firman con HMAC-SHA256 del cuerpo en la cabecera X-Prueba-Firma, y el tipo va en X-Prueba-Evento.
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

  parseWebhook({ headers, body, secret }: WebhookRequest): WebhookEvent {
    if (!safeEqual(headers['x-prueba-firma'] ?? '', hmacHex(secret, body))) return { kind: 'unauthorized' };
    const event = headers['x-prueba-evento'] ?? '';
    if (event === 'ping') return { kind: 'ping' };
    if (event === 'push') return pushEvent(body);
    return { kind: 'ignored', reason: `evento ${event}` };
  }
}

// Firma un aviso como lo haría la plataforma de pruebas.
export function signedWebhook(secret: string, payload: unknown, event = 'push'): { headers: Record<string, string>; body: string } {
  const body = JSON.stringify(payload);
  return { headers: { 'Content-Type': 'application/json', 'X-Prueba-Evento': event, 'X-Prueba-Firma': hmacHex(secret, body) }, body };
}
