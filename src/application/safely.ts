import type { PushOutcome } from '../domain/sync-record.ts';
import { plainText } from '../domain/values.ts';
import type { RemoteTarget } from './ports/out/remote-git.ts';

// Todo resultado de git pasa por aquí: el detalle se queda en texto plano.
// Los puertos git no deberían lanzar. Si lo hacen, el fallo cuenta como `failed` y no tumba al resto de plataformas.
export async function safely(target: RemoteTarget, operation: () => Promise<PushOutcome>): Promise<PushOutcome> {
  try {
    const outcome = await operation();
    return { platform: target.platform, result: outcome.result, detail: plainText(outcome.detail) };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return { platform: target.platform, result: 'failed', detail: plainText(detail) };
  }
}
