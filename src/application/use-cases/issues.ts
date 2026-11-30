import { DomainError } from '../../domain/errors.ts';
import type { Mirror } from '../../domain/mirror.ts';
import { platformId, type Platform } from '../../domain/platform.ts';
import { mirrorName, plainText } from '../../domain/values.ts';
import type { IssuesView, Issues, IssueView, PullRequestsView } from '../ports/in/minigit.ts';
import type { ConnectorCatalog } from '../ports/out/connector-catalog.ts';
import type { MirrorCatalog } from '../ports/out/mirror-catalog.ts';
import type { IssueSummary, PlatformApi } from '../ports/out/platform-api.ts';
import { labelsFrom } from '../views.ts';

export interface IssuesDeps {
  readonly catalog: MirrorCatalog;
  readonly connectors: ConnectorCatalog;
  readonly api: PlatformApi;
}

// Cuántas issues o pull requests de cada estado se muestran por plataforma.
export const ISSUE_LIMIT = 200;
const message = (error: unknown) => plainText(error instanceof Error ? error.message : String(error), 300);
const safeUrl = (url: string) => (/^https:\/\//.test(url) ? url : '');

// Las issues y pull requests de cada plataforma de un espejo. No se sincronizan: cada plataforma tiene las suyas.
export class IssuesUseCase implements Issues {
  readonly #deps: IssuesDeps;

  constructor(deps: IssuesDeps) {
    this.#deps = deps;
  }

  async issues(input: { mirror: string; state: string }): Promise<IssuesView> {
    const state = this.#state(input.state);
    const mirror = await this.#mirror(input.mirror);
    return { mirror: mirror.name, state, platforms: await this.#each(mirror, async (p, remote) => (await this.#deps.api.issues(p, remote, state, ISSUE_LIMIT)).map(issueView)) };
  }

  async pullRequests(input: { mirror: string; state: string }): Promise<PullRequestsView> {
    const state = this.#state(input.state);
    const mirror = await this.#mirror(input.mirror);
    return {
      mirror: mirror.name,
      state,
      platforms: await this.#each(mirror, async (p, remote) =>
        (await this.#deps.api.pullRequests(p, remote, state, ISSUE_LIMIT)).map((x) => ({
          number: x.number,
          title: plainText(x.title, 300),
          author: plainText(x.author, 100),
          state: x.state,
          draft: x.draft,
          source: plainText(x.source, 255),
          target: plainText(x.target, 255),
          createdAt: x.createdAt,
          webUrl: safeUrl(x.webUrl),
        })),
      ),
    };
  }

  async create(input: { mirror: string; platform: string; title: string; body: string }): Promise<IssueView> {
    const mirror = await this.#mirror(input.mirror);
    const platform = this.#platform(mirror, input.platform);
    const title = plainText(input.title, 255).replace(/\s+/g, ' ').trim();
    if (!title) throw DomainError.validation('La issue necesita un título.');
    if (input.body.length > 65_536) throw DomainError.validation('La descripción es demasiado larga.');
    try {
      return issueView(await this.#deps.api.createIssue(platform, mirror.remoteFor(platform), { title, body: input.body }));
    } catch (error) {
      throw DomainError.conflict(message(error));
    }
  }

  async setState(input: { mirror: string; platform: string; number: number; state: string }): Promise<void> {
    const mirror = await this.#mirror(input.mirror);
    const platform = this.#platform(mirror, input.platform);
    if (!Number.isSafeInteger(input.number) || input.number <= 0) throw DomainError.validation('Número de issue no válido.');
    const state = this.#state(input.state);
    try {
      await this.#deps.api.setIssueState(platform, mirror.remoteFor(platform), input.number, state);
    } catch (error) {
      throw DomainError.conflict(message(error));
    }
  }

  // Una consulta por plataforma, a la vez; una que falla no impide las demás.
  async #each<T>(mirror: Mirror, work: (platform: Platform, remote: string) => Promise<T[]>) {
    const labelOf = labelsFrom(this.#deps.connectors);
    return Promise.all(
      mirror.targets.map(async (t) => {
        const base = { platform: t.platform as string, label: labelOf(t.platform) };
        if (!this.#deps.api.canAutomate(t.platform)) return { ...base, items: [] as T[], error: 'Sin token para usar la API de esta plataforma.' };
        try {
          return { ...base, items: await work(t.platform, t.remote), error: null };
        } catch (error) {
          return { ...base, items: [] as T[], error: message(error) };
        }
      }),
    );
  }

  async #mirror(raw: string): Promise<Mirror> {
    const mirror = await this.#deps.catalog.get(mirrorName(raw));
    if (!mirror) throw DomainError.notFound(`No existe el espejo ${raw}.`);
    return mirror;
  }

  #platform(mirror: Mirror, raw: string): Platform {
    const platform = platformId(raw);
    if (!mirror.has(platform)) throw DomainError.validation(`El espejo no usa la plataforma ${platform}.`);
    if (!this.#deps.api.canAutomate(platform)) throw DomainError.validation(`Falta el token de ${labelsFrom(this.#deps.connectors)(platform)} para usar su API.`);
    return platform;
  }

  #state(raw: string): 'open' | 'closed' {
    if (raw !== 'open' && raw !== 'closed') throw DomainError.validation('El estado debe ser open o closed.');
    return raw;
  }
}

function issueView(i: IssueSummary): IssueView {
  return {
    number: i.number,
    title: plainText(i.title, 300),
    author: plainText(i.author, 100),
    state: i.state,
    comments: i.comments,
    labels: i.labels.map((l) => plainText(l, 60)).slice(0, 20),
    createdAt: i.createdAt,
    updatedAt: i.updatedAt,
    webUrl: safeUrl(i.webUrl),
  };
}
