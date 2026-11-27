import type { Incident, Notifier, SyncIssue } from '../../../application/ports/out/notifier.ts';

export type LogWrite = (message: string, fields: Readonly<Record<string, unknown>>) => void;

// Aviso en el registro del servidor. El usuario también lo ve en su `git push` y en la interfaz.
export class ConsoleNotifier implements Notifier {
  readonly #write: LogWrite;

  constructor(write: LogWrite = (message) => console.warn(message)) {
    this.#write = write;
  }

  async syncIssue(issue: SyncIssue): Promise<void> {
    const what = issue.status === 'diverged' ? 'divergencia' : 'cambio pendiente';
    const where = issue.failed.map((f) => f.label).join(', ');
    const base = issue.base ? issue.base.slice(0, 7) : 'ninguno todavía';
    this.#write(`[minigit] ${issue.mirror}/${issue.branch}: ${what} en ${where} (commit ${issue.commit.slice(0, 7)}, referencia ${base}).`, {
      event: 'sync_issue',
      mirror: issue.mirror,
      branch: issue.branch,
      status: issue.status,
      commit: issue.commit,
      base: issue.base,
      platforms: issue.failed.map((f) => f.platform),
    });
  }

  async incident(incident: Incident): Promise<void> {
    this.#write(`[minigit] ${incident.mirror}: ${incident.title}. ${incident.detail.replace(/\s*\n\s*/g, ' | ')}`, {
      event: 'incident',
      mirror: incident.mirror,
      title: incident.title,
      detail: incident.detail,
    });
  }
}
