import { DomainError } from '../../domain/errors.ts';
import { plainText } from '../../domain/values.ts';
import type { TestNotifications } from '../ports/in/minigit.ts';
import type { NotificationTester } from '../ports/out/notification-tester.ts';

// Manda un aviso de prueba por los canales configurados, para comprobar que llegan.
export class TestNotificationsUseCase implements TestNotifications {
  readonly #tester: NotificationTester;

  constructor(deps: { readonly tester: NotificationTester }) {
    this.#tester = deps.tester;
  }

  async execute(): Promise<{ results: string[] }> {
    let results: string[];
    try {
      results = await this.#tester.test();
    } catch (error) {
      throw DomainError.conflict(`No se pudo enviar el aviso de prueba: ${plainText(error instanceof Error ? error.message : String(error))}`);
    }
    if (results.length === 0) {
      throw DomainError.validation('No hay avisos por correo configurados (SMTP_HOST, SMTP_FROM y MINIGIT_NOTIFY_EMAIL).');
    }
    return { results };
  }
}
