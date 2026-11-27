import type { NotificationTester } from '../../../application/ports/out/notification-tester.ts';
import type { Incident, Notifier, SyncIssue } from '../../../application/ports/out/notifier.ts';

// Reparte cada aviso entre varios notificadores (consola, correo...). Si uno falla, los demás siguen.
export class CompositeNotifier implements Notifier, NotificationTester {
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

  async test(): Promise<string[]> {
    const results: string[] = [];
    for (const n of this.#notifiers) {
      if ('test' in n && typeof n.test === 'function') results.push(await (n.test as () => Promise<string>)());
    }
    return results;
  }
}
