import { DomainError } from '../../domain/errors.ts';
import { platformId } from '../../domain/platform.ts';
import { errorText, mirrorName, repositoryKey } from '../../domain/values.ts';
import type { DeletedView, DeleteEverywhere, DeleteItem, DeleteMirror, OutcomeView } from '../ports/in/minigit.ts';
import type { Clock } from '../ports/out/clock.ts';
import type { ConnectorCatalog } from '../ports/out/connector-catalog.ts';
import type { DeleteKeyStore } from '../ports/out/delete-key.ts';
import type { MirrorCatalog } from '../ports/out/mirror-catalog.ts';
import type { PlatformApi } from '../ports/out/platform-api.ts';
import { labelsFrom } from '../views.ts';

export interface DeleteEverywhereDeps {
  readonly catalog: MirrorCatalog;
  readonly connectors: ConnectorCatalog;
  readonly api: PlatformApi;
  readonly deleteMirror: DeleteMirror;
  readonly keys: DeleteKeyStore;
  readonly clock: Clock;
}

const MIN_KEY = 6;
const MAX_KEY = 200;
const MAX_ITEMS = 200;
// Tras varios intentos con una clave equivocada, un rato sin poder probar.
const MAX_FAILURES = 5;
const LOCK_MS = 5 * 60_000;

// Borra repositorios de verdad: un proyecto de Minigit en todos sus servicios y después en Minigit, o un
// repositorio suelto de una cuenta. Pide la clave para borrar. Los servicios de un proyecto se borran uno
// detrás de otro y se para en el primer fallo: el proyecto sigue en Minigit hasta que no queda ninguno.
export class DeleteEverywhereUseCase implements DeleteEverywhere {
  readonly #deps: DeleteEverywhereDeps;
  #failures = 0;
  #lockedUntil = 0;

  constructor(deps: DeleteEverywhereDeps) {
    this.#deps = deps;
  }

  async keyStatus(): Promise<{ set: boolean }> {
    return { set: await this.#deps.keys.isSet() };
  }

  async setKey(input: { key: string; current?: string | undefined }): Promise<void> {
    const key = typeof input.key === 'string' ? input.key : '';
    if (key.trim().length < MIN_KEY) throw DomainError.validation(`La clave para borrar necesita al menos ${MIN_KEY} caracteres.`);
    if (key.length > MAX_KEY) throw DomainError.validation('La clave para borrar es demasiado larga.');
    if (await this.#deps.keys.isSet()) await this.#check(input.current ?? '', 'La clave de ahora no es correcta.');
    await this.#deps.keys.set(key);
  }

  async execute(input: { key: string; items: readonly DeleteItem[] }): Promise<{ results: readonly DeletedView[] }> {
    if (!Array.isArray(input.items) || input.items.length === 0) throw DomainError.validation('Indica qué borrar.');
    if (input.items.length > MAX_ITEMS) throw DomainError.validation(`Como mucho ${MAX_ITEMS} de una vez.`);
    if (!(await this.#deps.keys.isSet())) throw DomainError.validation('Primero pon una clave para borrar en Ajustes.');
    await this.#check(input.key, 'La clave para borrar no es correcta.');
    const results: DeletedView[] = [];
    for (const item of input.items) results.push(item.mirror ? await this.#mirror(item.mirror) : await this.#repository(item));
    return { results };
  }

  // Comprueba la clave; con demasiados fallos seguidos no deja probar durante un rato.
  async #check(key: string, wrong: string): Promise<void> {
    const now = this.#deps.clock.now().getTime();
    if (now < this.#lockedUntil) {
      const minutes = Math.ceil((this.#lockedUntil - now) / 60_000);
      throw DomainError.validation(`Demasiados intentos con una clave equivocada. Vuelve a probar dentro de ${minutes} min.`);
    }
    if (typeof key === 'string' && key.length <= MAX_KEY && (await this.#deps.keys.verify(key))) {
      this.#failures = 0;
      return;
    }
    this.#failures++;
    if (this.#failures >= MAX_FAILURES) {
      this.#failures = 0;
      this.#lockedUntil = now + LOCK_MS;
    }
    throw DomainError.validation(wrong);
  }

  async #mirror(input: string): Promise<DeletedView> {
    const { catalog, deleteMirror } = this.#deps;
    const name = mirrorName(input);
    const mirror = await catalog.get(name);
    if (!mirror) return { name, deleted: false, outcomes: [{ platform: 'minigit', label: 'Minigit', result: 'failed', detail: 'No existe ese proyecto en Minigit.' }] };
    const outcomes: OutcomeView[] = [];
    for (const target of mirror.targets) {
      const outcome = await this.#delete(target.platform, target.remote);
      outcomes.push(outcome);
      if (outcome.result !== 'ok') return { name, deleted: false, outcomes: [...outcomes, ...this.#untouched(mirror.targets.slice(outcomes.length))] };
    }
    try {
      await deleteMirror.execute({ mirror: name, confirm: name });
      outcomes.push({ platform: 'minigit', label: 'Minigit', result: 'ok', detail: 'Borrado' });
      return { name, deleted: true, outcomes };
    } catch (error) {
      outcomes.push({ platform: 'minigit', label: 'Minigit', result: 'failed', detail: errorText(error) });
      return { name, deleted: false, outcomes };
    }
  }

  async #repository(item: DeleteItem): Promise<DeletedView> {
    const { connectors, catalog } = this.#deps;
    if (!item.platform || !item.remote) throw DomainError.validation('Indica el proyecto, o la cuenta y el repositorio.');
    const platform = platformId(item.platform);
    const name = item.remote.replace(/\/+$/, '').replace(/\.git$/i, '').split(/[/:]/).pop() || item.remote;
    if (!connectors.accepts(platform, item.remote)) throw DomainError.validation(`${name} no es de esa cuenta.`);
    // Si es parte de un proyecto de Minigit, se borra el proyecto entero: suelto dejaría el proyecto roto.
    const owner = (await catalog.list()).find((m) => m.targets.some((t) => repositoryKey(t.remote) === repositoryKey(item.remote!)));
    if (owner) throw DomainError.validation(`${name} es parte del proyecto ${owner.name} de Minigit: bórralo como proyecto.`);
    const outcome = await this.#delete(platform, item.remote);
    return { name, deleted: outcome.result === 'ok', outcomes: [outcome] };
  }

  async #delete(platform: string, remote: string): Promise<OutcomeView> {
    const { api } = this.#deps;
    const label = labelsFrom(this.#deps.connectors)(platform);
    if (!api.canAutomate(platform)) return { platform, label, result: 'failed', detail: `Falta el token de ${label}.` };
    try {
      const r = await api.deleteRepository(platform, remote);
      return { platform, label, result: 'ok', detail: r === 'missing' ? 'Ya no estaba' : 'Borrado' };
    } catch (error) {
      return { platform, label, result: 'failed', detail: errorText(error) };
    }
  }

  #untouched(targets: readonly { readonly platform: string }[]): OutcomeView[] {
    const label = labelsFrom(this.#deps.connectors);
    return targets.map((t) => ({ platform: t.platform, label: label(t.platform), result: 'rejected' as const, detail: 'Sin tocar (se paró en el fallo anterior)' }));
  }
}
