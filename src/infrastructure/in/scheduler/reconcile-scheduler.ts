import type { Reconcile, ReconcileReport } from '../../../application/ports/in/minigit.ts';

export interface ReconcileSchedulerOptions {
  readonly reconcile: Reconcile;
  // Cada cuánto se pone al día (reintentos y lo que no se replicó).
  readonly intervalMs: number;
  // Cada cuánto se consultan además las plataformas; 0: nunca.
  readonly pollEveryMs: number;
  readonly onReport?: (report: ReconcileReport) => void;
  readonly onError?: (error: unknown) => void;
  readonly now?: () => number;
}

// Adaptador de entrada que lanza la puesta al día periódica. Nunca se solapa consigo misma: si una vuelta
// tarda más que el intervalo, la siguiente espera.
export class ReconcileScheduler {
  readonly #options: ReconcileSchedulerOptions;
  #timer: ReturnType<typeof setTimeout> | null = null;
  #running: Promise<void> | null = null;
  #lastPoll = Number.NEGATIVE_INFINITY;
  #stopped = false;

  constructor(options: ReconcileSchedulerOptions) {
    this.#options = options;
  }

  // Primera vuelta enseguida (y consultando las plataformas), después cada intervalo.
  start(): void {
    this.#stopped = false;
    this.#schedule(0);
  }

  // Deja de programar vueltas y espera a que termine la que esté en marcha.
  async stop(): Promise<void> {
    this.#stopped = true;
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
    await this.#running;
  }

  runOnce(): Promise<void> {
    if (this.#running) return this.#running;
    const now = (this.#options.now ?? Date.now)();
    const poll = this.#options.pollEveryMs > 0 && now - this.#lastPoll >= this.#options.pollEveryMs;
    if (poll) this.#lastPoll = now;
    this.#running = this.#options.reconcile
      .execute({ pollPlatforms: poll })
      .then((report) => this.#options.onReport?.(report))
      .catch((error: unknown) => this.#options.onError?.(error))
      .finally(() => {
        this.#running = null;
      });
    return this.#running;
  }

  #schedule(delay: number): void {
    if (this.#stopped) return;
    this.#timer = setTimeout(() => {
      void this.runOnce().then(() => this.#schedule(this.#options.intervalMs));
    }, delay);
    this.#timer.unref();
  }
}
