import type { Incident, Notifier, SyncIssue } from '../../../application/ports/out/notifier.ts';

const REPEAT_AFTER_MS = 6 * 60 * 60 * 1000;

// Avisos del escritorio (junto al icono de la bandeja): cortos, para que se lean de un vistazo. El detalle
// está en la página de Minigit, que se abre al pulsar el aviso. Un mismo problema (por ejemplo, un reintento
// que vuelve a fallar cada minuto sin red) solo se avisa una vez cada pocas horas.
export class DesktopNotifier implements Notifier {
  readonly #show: (title: string, text: string) => Promise<void>;
  readonly #now: () => number;
  readonly #seen = new Map<string, number>();

  constructor(show: (title: string, text: string) => Promise<void>, now: () => number = Date.now) {
    this.#show = show;
    this.#now = now;
  }

  async syncIssue(issue: SyncIssue): Promise<void> {
    const where = issue.failed.map((f) => f.label).join(', ');
    const key = `sync:${issue.mirror}:${issue.branch}:${issue.status}:${issue.commit}:${where}`;
    if (!this.#fresh(key)) return;
    const what = issue.status === 'diverged' ? `${where} tiene otra historia: decide qué versión vale.` : `No se pudo replicar en ${where}; se reintentará solo.`;
    await this.#show(`${issue.mirror} / ${issue.branch}`, what);
  }

  async incident(incident: Incident): Promise<void> {
    if (!this.#fresh(`incident:${incident.mirror}:${incident.title}`)) return;
    await this.#show(String(incident.mirror), incident.title);
  }

  #fresh(key: string): boolean {
    const now = this.#now();
    const last = this.#seen.get(key);
    if (last !== undefined && now - last < REPEAT_AFTER_MS) return false;
    this.#seen.set(key, now);
    if (this.#seen.size > 500) {
      for (const [k, at] of this.#seen) if (now - at >= REPEAT_AFTER_MS) this.#seen.delete(k);
    }
    return true;
  }
}
