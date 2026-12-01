import type { Incident, Notifier, SyncIssue } from '../../../application/ports/out/notifier.ts';

// Reparte cada aviso entre varios notificadores (consola, actividad, junto al reloj...). Si uno falla, los demás siguen.
export class CompositeNotifier implements Notifier {
  readonly #notifiers: readonly Notifier[];

  constructor(notifiers: readonly Notifier[]) {
    this.#notifiers = notifiers;
  }

  async syncIssue(issue: SyncIssue): Promise<void> {
    await Promise.allSettled(this.#notifiers.map((n) => n.syncIssue(issue)));
  }

  async incident(incident: Incident): Promise<void> {
    await Promise.allSettled(this.#notifiers.map((n) => n.incident(incident)));
  }


}
