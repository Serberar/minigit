import type { Incident, Notifier, SyncIssue } from '../../../application/ports/out/notifier.ts';
import { sendMail, type Mail, type SmtpOptions } from './smtp.ts';

export interface EmailNotifierOptions {
  readonly smtp: SmtpOptions;
  readonly to: readonly string[];
  // Dirección de la interfaz, para enlazarla en los correos.
  readonly link: string | null;
  // El mismo aviso no se repite en este tiempo.
  readonly dedupeMs?: number;
  // Máximo de correos por hora; al pasarse se manda uno solo avisando y se calla hasta la hora siguiente.
  readonly maxPerHour?: number;
  readonly send?: (smtp: SmtpOptions, mail: Mail) => Promise<void>;
  readonly logError?: (message: string) => void;
  readonly now?: () => number;
}

// Avisos por correo. Se envían en segundo plano (un push no espera al servidor de correo), en orden, sin
// repetir el mismo aviso y con un máximo por hora para no inundar el buzón.
export class EmailNotifier implements Notifier {
  readonly #options: EmailNotifierOptions;
  readonly #sent = new Map<string, number>();
  #queue: Promise<void> = Promise.resolve();
  #hourStart = 0;
  #inHour = 0;
  #silenced = false;

  constructor(options: EmailNotifierOptions) {
    this.#options = options;
  }

  async syncIssue(issue: SyncIssue): Promise<void> {
    const what = issue.status === 'diverged' ? 'divergencia' : 'cambio pendiente';
    const where = issue.failed.map((f) => f.label).join(', ');
    const lines = [
      `Espejo: ${issue.mirror}`,
      `Rama: ${issue.branch}`,
      `Situación: ${what} en ${where}`,
      `Commit: ${issue.commit}`,
      `Referencia común: ${issue.base ?? 'ninguna todavía'}`,
      '',
      issue.status === 'diverged'
        ? 'La plataforma tiene commits que Minigit no tiene. No se ha sobrescrito nada: decide cómo resolverlo desde Minigit.'
        : 'Minigit lo reintentará solo. También puedes reintentarlo desde la interfaz.',
    ];
    this.#enqueue(`${issue.mirror}|${issue.branch}|${issue.status}|${issue.commit}|${where}`, {
      subject: `[Minigit] ${issue.mirror}/${issue.branch}: ${what} en ${where}`,
      text: this.#withLink(lines),
    });
  }

  async incident(incident: Incident): Promise<void> {
    this.#enqueue(`${incident.mirror}|${incident.title}|${incident.detail}`, {
      subject: `[Minigit] ${incident.mirror}: ${incident.title}`,
      text: this.#withLink([`Espejo: ${incident.mirror}`, '', incident.title, incident.detail]),
    });
  }

  // Correo de prueba, enviado ya (no en segundo plano) para poder informar de si funcionó.
  async test(): Promise<string> {
    await (this.#options.send ?? sendMail)(this.#options.smtp, {
      to: this.#options.to,
      subject: '[Minigit] Correo de prueba',
      text: this.#withLink(['Si lees esto, los avisos de Minigit por correo funcionan.']),
    });
    return `Correo de prueba enviado a ${this.#options.to.join(', ')}.`;
  }

  // Para pruebas y paradas ordenadas.
  idle(): Promise<void> {
    return this.#queue;
  }

  #withLink(lines: string[]): string {
    return [...lines, ...(this.#options.link ? ['', `Minigit: ${this.#options.link}`] : [])].join('\n');
  }

  #enqueue(key: string, mail: Omit<Mail, 'to'>): void {
    const now = (this.#options.now ?? Date.now)();
    const dedupeMs = this.#options.dedupeMs ?? 24 * 60 * 60 * 1000;
    for (const [k, at] of this.#sent) if (now - at > dedupeMs) this.#sent.delete(k);
    if (this.#sent.has(key)) return;
    this.#sent.set(key, now);

    if (now - this.#hourStart >= 60 * 60 * 1000) {
      this.#hourStart = now;
      this.#inHour = 0;
      this.#silenced = false;
    }
    const max = this.#options.maxPerHour ?? 30;
    if (this.#silenced) return;
    if (this.#inHour >= max) {
      this.#silenced = true;
      mail = {
        subject: '[Minigit] Demasiados avisos',
        text: this.#withLink([`Se han superado ${max} avisos en una hora. No se enviarán más hasta la hora siguiente: revisa Minigit.`]),
      };
    }
    this.#inHour += 1;
    const full: Mail = { ...mail, to: this.#options.to };
    this.#queue = this.#queue.then(() =>
      (this.#options.send ?? sendMail)(this.#options.smtp, full).catch((error: unknown) => {
        (this.#options.logError ?? ((m: string) => console.error(m)))(`[minigit] no se pudo enviar un aviso por correo: ${(error as Error).message}`);
      }),
    );
  }
}
