import type { Incident, Notifier, SyncIssue } from '../../../application/ports/out/notifier.ts';

// Aviso por consola del servidor. El usuario también lo ve en su `git push` y en la interfaz.
export class ConsoleNotifier implements Notifier {
  readonly #write: (line: string) => void;

  constructor(write: (line: string) => void = (line) => console.warn(line)) {
    this.#write = write;
  }

  async syncIssue(issue: SyncIssue): Promise<void> {
    const what = issue.status === 'diverged' ? 'divergencia' : 'cambio pendiente';
    const where = issue.failed.map((f) => f.label).join(', ');
    const base = issue.base ? issue.base.slice(0, 7) : 'ninguno todavía';
    this.#write(
      `[minigit] ${issue.mirror}/${issue.branch}: ${what} en ${where} (commit ${issue.commit.slice(0, 7)}, referencia ${base}).`,
    );
  }

  async incident(incident: Incident): Promise<void> {
    this.#write(`[minigit] ${incident.mirror}: ${incident.title}. ${incident.detail.replace(/\s*\n\s*/g, ' | ')}`);
  }
}
