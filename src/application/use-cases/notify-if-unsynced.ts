import type { SyncRecord } from '../../domain/sync-record.ts';
import type { Notifier } from '../ports/out/notifier.ts';
import type { LabelOf } from '../views.ts';

// Un aviso que falla no debe deshacer una sincronización ya guardada.
export async function notifyIfUnsynced(notifier: Notifier, record: SyncRecord, labelOf: LabelOf): Promise<void> {
  const { pending, status } = record;
  if (!pending || (status !== 'pending' && status !== 'diverged')) return;
  try {
    await notifier.syncIssue({
      mirror: record.mirror,
      branch: record.branch,
      status,
      commit: pending.commit,
      base: record.base,
      failed: pending.failed.map((platform) => ({ platform, label: labelOf(platform) })),
    });
  } catch {
    // El estado ya está guardado y visible en la interfaz.
  }
}
