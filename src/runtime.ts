import type { Minigit } from './application/ports/in/minigit.ts';
import type { Config } from './infrastructure/config/config.ts';
import type { Logger } from './infrastructure/config/logger.ts';
import { ReconcileScheduler } from './infrastructure/in/scheduler/reconcile-scheduler.ts';

// Puesta al día periódica (la misma en el servidor y en la app de escritorio): reintentos, lo que llegó sin
// replicarse y cambios en las plataformas.
export function reconcileScheduler(app: Minigit, config: Config, logger: Logger): ReconcileScheduler {
  return new ReconcileScheduler({
    reconcile: app.reconcile,
    intervalMs: config.reconcileMs,
    pollEveryMs: config.pollMs,
    onReport: (r) => {
      const fields = { event: 'reconcile', retried: r.retried, synced: r.synced, pulled: r.pulled, errors: r.errors.length };
      if (r.retried || r.synced || r.pulled) {
        logger.info(`Puesta al día: ${r.retried} reintentos, ${r.synced} ramas replicadas, ${r.pulled} cambios traídos de las plataformas.`, fields);
      } else {
        logger.debug('Puesta al día sin cambios', fields);
      }
      for (const e of r.errors) logger.warn(`Aviso: ${e}`, { event: 'reconcile_error' });
    },
    onError: (error) => logger.error('La puesta al día falló', { event: 'reconcile_failed', error }),
  });
}
