import type { Platform } from '../../../domain/platform.ts';
import type { MirrorName } from '../../../domain/values.ts';

// Secretos compartidos con cada plataforma para firmar sus avisos (webhooks). Uno por espejo y plataforma.
export interface WebhookSecrets {
  // El secreto de ese espejo y plataforma; si no existe, lo crea.
  secretFor(mirror: MirrorName, platform: Platform): Promise<string>;
  // Olvida los secretos de un espejo (al borrarlo).
  forget(mirror: MirrorName): Promise<void>;
  // Los secretos de un espejo pasan a otro nombre (al renombrarlo).
  rename(from: MirrorName, to: MirrorName): Promise<void>;
}
