import { randomBytes } from 'node:crypto';
import { chmod } from 'node:fs/promises';
import path from 'node:path';
import type { WebhookSecrets } from '../../../application/ports/out/webhook-secrets.ts';
import type { Platform } from '../../../domain/platform.ts';
import type { MirrorName } from '../../../domain/values.ts';
import { JsonFile } from './json-file.ts';

interface SecretsData {
  // "<espejo>/<plataforma>" -> secreto
  secrets: Record<string, string>;
}

// Secretos de los webhooks en <datos>/secrets/webhooks.json, legible solo por el usuario del servidor.
export class JsonWebhookSecrets implements WebhookSecrets {
  readonly #file: JsonFile<SecretsData>;
  readonly #path: string;

  constructor(dataDir: string) {
    this.#path = path.join(dataDir, 'secrets', 'webhooks.json');
    this.#file = new JsonFile(this.#path, () => ({ secrets: {} }));
  }

  async secretFor(mirror: MirrorName, platform: Platform): Promise<string> {
    const key = `${mirror}/${platform}`;
    const existing = (await this.#file.read()).secrets[key];
    if (existing) return existing;
    let created = '';
    await this.#file.update((data) => {
      // Si otro lo creó mientras tanto, se queda el suyo.
      created = data.secrets[key] ?? randomBytes(32).toString('hex');
      return { secrets: { ...data.secrets, [key]: created } };
    });
    await chmod(this.#path, 0o600).catch(() => undefined);
    return created;
  }

  async rename(from: MirrorName, to: MirrorName): Promise<void> {
    await this.#file.update((data) => ({
      secrets: Object.fromEntries(
        Object.entries(data.secrets).map(([key, value]) => [key.startsWith(`${from}/`) ? `${to}/${key.slice(from.length + 1)}` : key, value]),
      ),
    }));
  }

  async forget(mirror: MirrorName): Promise<void> {
    await this.#file.update((data) => ({
      secrets: Object.fromEntries(Object.entries(data.secrets).filter(([key]) => !key.startsWith(`${mirror}/`))),
    }));
  }
}
