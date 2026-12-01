import type { Server } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { KeyedLock } from './application/keyed-lock.ts';
import type { Minigit } from './application/ports/in/minigit.ts';
import { GetMirrorUseCase } from './application/use-cases/get-mirror.ts';
import { GetWebhooksUseCase } from './application/use-cases/get-webhooks.ts';
import { ConfigureWebhooksUseCase } from './application/use-cases/configure-webhooks.ts';
import { CreateMirrorUseCase } from './application/use-cases/create-mirror.ts';
import { DeleteMirrorUseCase, EditMirrorUseCase, RenameMirrorUseCase } from './application/use-cases/manage-mirror.ts';
import { ListConnectorsUseCase } from './application/use-cases/list-connectors.ts';
import { ListMirrorsUseCase } from './application/use-cases/list-mirrors.ts';
import { MigrateMirrorUseCase } from './application/use-cases/migrate-mirror.ts';
import { PushChangeUseCase } from './application/use-cases/push-change.ts';
import { PushTagsUseCase } from './application/use-cases/push-tags.ts';
import { RegisterMirrorUseCase } from './application/use-cases/register-mirror.ts';
import { ReceiveWebhookUseCase } from './application/use-cases/receive-webhook.ts';
import { DeleteRefUseCase, PreviewRefDeletionUseCase } from './application/use-cases/delete-ref.ts';
import { AdoptRepositoryUseCase, ListAccountsUseCase, ListPlatformRepositoriesUseCase } from './application/use-cases/accounts.ts';
import { RepositorySettingsUseCase } from './application/use-cases/repository-settings.ts';
import { CollaboratorsUseCase } from './application/use-cases/collaborators.ts';
import { IssuesUseCase } from './application/use-cases/issues.ts';
import { LocalProjectsUseCase } from './application/use-cases/local-projects.ts';
import { GitLocalWorkspace } from './infrastructure/out/git/local-workspace.ts';
import { LocalIdentityUseCase } from './application/use-cases/local-identity.ts';
import { AccountSetupUseCase } from './application/use-cases/account-setup.ts';
import { AdoptBatchUseCase } from './application/use-cases/adopt-batch.ts';
import { ProjectsUseCase } from './application/use-cases/projects.ts';
import type { ConnectorSetup } from './application/ports/out/connector-setup.ts';
import { EnvironmentConnectorSetup } from './infrastructure/out/connectors/setup.ts';
import { GitLocalIdentity, type GitLocalIdentityOptions } from './infrastructure/out/git/local-identity.ts';
import { runGit } from './infrastructure/out/git/run-git.ts';
import { GetOverviewUseCase } from './application/use-cases/get-overview.ts';
import { ExploreRepositoryUseCase } from './application/use-cases/explore-repository.ts';
import { GitRepositoryBrowser } from './infrastructure/out/git/repository-browser.ts';
import { ReconcileUseCase } from './application/use-cases/reconcile.ts';
import { PlatformPuller } from './application/platform-puller.ts';
import { PreviewResolutionUseCase, ResolveDivergenceUseCase } from './application/use-cases/resolve-divergence.ts';
import { RecoverInterruptedUseCase } from './application/use-cases/recover-interrupted.ts';
import { RetryPendingUseCase } from './application/use-cases/retry-pending.ts';
import { SyncMirrorUseCase } from './application/use-cases/sync-mirror.ts';
import { isLoopback, type Config } from './infrastructure/config/config.ts';
import type { Secrets } from './infrastructure/config/secrets.ts';
import { diskHealth } from './infrastructure/config/health.ts';
import { createLogger, type Logger } from './infrastructure/config/logger.ts';
import { HttpAuth } from './infrastructure/in/http/auth.ts';
import { createHttpServer, type DesktopControls } from './infrastructure/in/http/http-server.ts';
import { SystemClock } from './infrastructure/out/clock/system-clock.ts';
import { ConnectorRegistry } from './infrastructure/out/connectors/connector-registry.ts';
import type { PlatformConnector } from './infrastructure/out/connectors/platform-connector.ts';
import { BareRepositoryProvisioner } from './infrastructure/out/git/bare-repository-provisioner.ts';
import { GitRemote } from './infrastructure/out/git/git-remote.ts';
import { readFileSync } from 'node:fs';
import type { Notifier } from './application/ports/out/notifier.ts';
import { TestNotificationsUseCase } from './application/use-cases/test-notifications.ts';
import { CompositeNotifier } from './infrastructure/out/notify/composite-notifier.ts';
import { ConsoleNotifier } from './infrastructure/out/notify/console-notifier.ts';
import { EmailNotifier } from './infrastructure/out/notify/email-notifier.ts';
import { openSqliteStorage } from './infrastructure/out/sqlite/open-storage.ts';
import { SqliteMirrorCatalog, SqliteSyncRecordStore } from './infrastructure/out/sqlite/sqlite-stores.ts';
import { SqliteActivityLog } from './infrastructure/out/sqlite/sqlite-activity-log.ts';
import { JsonActivityLog } from './infrastructure/out/persistence/json-activity-log.ts';
import type { ActivityLog } from './application/ports/out/activity-log.ts';
import { ActivityNotifier, ListActivityUseCase, withActivity } from './application/activity.ts';
import type { MirrorCatalog } from './application/ports/out/mirror-catalog.ts';
import type { SyncRecordStore } from './application/ports/out/sync-record-store.ts';
import { JsonMirrorCatalog } from './infrastructure/out/persistence/json-mirror-catalog.ts';
import { JsonSyncRecordStore } from './infrastructure/out/persistence/json-sync-record-store.ts';
import { JsonWebhookSecrets } from './infrastructure/out/persistence/json-webhook-secrets.ts';
import { JsonHiddenRepositories } from './infrastructure/out/persistence/json-hidden-repositories.ts';
import { JsonWorkFolder } from './infrastructure/out/persistence/json-work-folder.ts';

export const WEB_DIR = fileURLToPath(new URL('../web/', import.meta.url));
const VERSION = (JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }).version;

export interface MinigitParts {
  readonly config: Config;
  readonly connectors: readonly PlatformConnector[];
  readonly secrets: Secrets;
  // Protocolos git permitidos hacia las plataformas. Por defecto https y ssh.
  readonly gitProtocols?: readonly string[];
  // Registro. Por defecto, el del formato y nivel de la configuración.
  readonly logger?: Logger;
  // Dónde están la carpeta del usuario, ~/.ssh y la configuración global de git. Por defecto, los del sistema.
  readonly localIdentity?: GitLocalIdentityOptions;
  // Cuentas configurables desde la interfaz (app de escritorio). Por defecto, solo las del entorno.
  readonly connectorSetup?: (registry: ConnectorRegistry) => ConnectorSetup;
  // Avisos además de los de siempre (en la app de escritorio, junto al icono de la bandeja).
  readonly notifiers?: readonly Notifier[];
  // Solo en la app de escritorio.
  readonly desktop?: DesktopControls;
  // Cuánto dura una sesión de la interfaz. Por defecto, 12 horas.
  readonly sessionTtlMs?: number;
}

// Raíz de composición: el único sitio que conoce a la vez casos de uso, conectores y adaptadores.
export interface MinigitInstance {
  readonly app: Minigit;
  readonly server: Server;
  readonly connectors: ConnectorRegistry;
  readonly logger: Logger;
  // Autenticación de la interfaz (la app de escritorio la usa para abrir el navegador con la sesión iniciada).
  readonly auth: HttpAuth;
  // Cierra la base de datos. También se cierra sola cuando el servidor se cierra.
  close(): void;
}

export function createMinigit(parts: MinigitParts): MinigitInstance {
  const { config, secrets } = parts;
  const reposDir = path.join(config.dataDir, 'repos');
  const connectors = new ConnectorRegistry(parts.connectors);
  const logger =
    parts.logger ??
    createLogger({ format: config.logFormat, level: config.logLevel, secrets: () => [secrets.apiToken, secrets.hookToken, ...connectors.secrets()] });
  let catalog: MirrorCatalog;
  let records: SyncRecordStore;
  let activity: ActivityLog;
  let close = (): void => undefined;
  if (config.storage === 'sqlite') {
    const storage = openSqliteStorage(config.dataDir);
    if (storage.imported) {
      logger.info(`Datos pasados de JSON a SQLite: ${storage.imported.mirrors} espejos y ${storage.imported.records} ramas.`, {
        event: 'storage_migrated',
        ...storage.imported,
      });
    }
    catalog = new SqliteMirrorCatalog(storage.db);
    records = new SqliteSyncRecordStore(storage.db);
    activity = new SqliteActivityLog(storage.db);
    close = () => storage.db.close();
  } else {
    catalog = new JsonMirrorCatalog(config.dataDir);
    records = new JsonSyncRecordStore(config.dataDir);
    activity = new JsonActivityLog(config.dataDir);
  }
  const repositories = new BareRepositoryProvisioner({
    reposDir,
    serverUrl: config.serverUrl,
    hookHeaderFile: secrets.hookHeaderFile,
    publicUrl: config.publicUrl,
  });
  const git = new GitRemote({
    reposDir,
    credentials: connectors,
    timeoutMs: config.gitTimeoutMs,
    ...(parts.gitProtocols ? { allowedProtocols: parts.gitProtocols } : {}),
  });
  const channels: Notifier[] = [new ConsoleNotifier((message, fields) => logger.warn(message, fields))];
  if (config.email) {
    const { host, port, secure, user, password, from, to, caFile } = config.email;
    channels.push(
      new EmailNotifier({
        smtp: { host, port, secure, user, password, from, ca: caFile ? readFileSync(caFile, 'utf8') : undefined },
        to,
        link: config.publicUrl ?? config.serverUrl,
        logError: (message: string) => logger.error(message, { event: 'email_failed' }),
      }),
    );
  }
  const clock = new SystemClock();
  channels.push(new ActivityNotifier(activity, clock), ...(parts.notifiers ?? []));
  const notifier = new CompositeNotifier(channels);
  const lock = new KeyedLock();
  const sync = { catalog, records, repositories, git, connectors, notifier, clock, lock };

  const webhookSecrets = new JsonWebhookSecrets(config.dataDir);
  const baseUrl = config.publicUrl ?? config.serverUrl;
  const registerMirror = new RegisterMirrorUseCase({ catalog, repositories, connectors, clock, lock });
  const configureWebhooks = new ConfigureWebhooksUseCase({ catalog, connectors, secrets: webhookSecrets, api: connectors, baseUrl });
  const pushChange = new PushChangeUseCase(sync);
  const manage = { catalog, records, repositories, connectors, secrets: webhookSecrets, api: connectors, lock, pushChange, baseUrl };
  const pushTags = new PushTagsUseCase(sync);
  const puller = new PlatformPuller({ repositories, git, connectors, notifier, lock, pushChange, pushTags });
  const retryPending = new RetryPendingUseCase(sync);
  const syncMirror = new SyncMirrorUseCase({ catalog, records, repositories, pushChange });
  const reconcile = new ReconcileUseCase({ catalog, records, repositories, git, clock, retryPending, syncMirror, puller });
  const listMirrors = new ListMirrorsUseCase({ catalog, records, repositories, connectors });
  const createMirror = new CreateMirrorUseCase({ catalog, connectors, api: connectors, registerMirror, configureWebhooks, baseUrl });
  const migrateMirror = new MigrateMirrorUseCase(sync);
  const local = isLoopback(config.host);
  const workspace = new GitLocalWorkspace();
  const localProjects = new LocalProjectsUseCase({
    enabled: local,
    workspace,
    catalog,
    repositories,
    connectors,
    clock,
    roots: config.localRoots.length ? config.localRoots : null,
    workFolder: new JsonWorkFolder(config.dataDir),
    auth: connectors,
  });
  const raw: Minigit = {
    listConnectors: new ListConnectorsUseCase({ connectors }),
    registerMirror,
    listMirrors,
    getMirror: new GetMirrorUseCase({ catalog, records, repositories, connectors }),
    pushChange,
    retryPending,
    previewResolution: new PreviewResolutionUseCase(sync),
    resolveDivergence: new ResolveDivergenceUseCase(sync),
    previewRefDeletion: new PreviewRefDeletionUseCase(sync),
    deleteRef: new DeleteRefUseCase(sync),
    migrateMirror,
    pushTags,
    recoverInterrupted: new RecoverInterruptedUseCase({ catalog, records, repositories }),
    syncMirror,
    receiveWebhook: new ReceiveWebhookUseCase({ catalog, records, connectors, notifier, secrets: webhookSecrets, puller }),
    getWebhooks: new GetWebhooksUseCase({ catalog, connectors, secrets: webhookSecrets, baseUrl }),
    createMirror,
    configureWebhooks,
    editMirror: new EditMirrorUseCase(manage),
    renameMirror: new RenameMirrorUseCase(manage),
    deleteMirror: new DeleteMirrorUseCase(manage),
    testNotifications: new TestNotificationsUseCase({ tester: notifier }),
    reconcile,
    getOverview: new GetOverviewUseCase({ listMirrors, records, catalog, connectors, reconcile }),
    listActivity: new ListActivityUseCase({ log: activity, catalog, records, connectors }),
    localProjects,
    accountSetup: new AccountSetupUseCase({ setup: parts.connectorSetup?.(connectors) ?? new EnvironmentConnectorSetup(), catalog, api: connectors }),
    localIdentity: new LocalIdentityUseCase({ enabled: local, store: new GitLocalIdentity(parts.localIdentity) }),
    explore: new ExploreRepositoryUseCase({ catalog, repositories, browser: new GitRepositoryBrowser(reposDir) }),
    listAccounts: new ListAccountsUseCase({ connectors, api: connectors }),
    listPlatformRepositories: new ListPlatformRepositoriesUseCase({ catalog, connectors, api: connectors }),
    adoptRepository: new AdoptRepositoryUseCase({ createMirror, migrateMirror }),
    // Cada repositorio pasa por la conversión de uno solo ya registrada en la actividad (app, más abajo).
    projects: new ProjectsUseCase({
      // A través de la app: lo que se cambia queda en la actividad.
      listAccounts: { execute: () => app.listAccounts.execute() },
      listRepositories: { execute: (input) => app.listPlatformRepositories.execute(input) },
      listMirrors: { execute: () => app.listMirrors.execute() },
      localProjects,
      repositorySettings: { get: (input) => app.repositorySettings.get(input), update: (input) => app.repositorySettings.update(input) },
      connectors,
      api: connectors,
      clock,
      hidden: new JsonHiddenRepositories(config.dataDir),
      repositories,
      local: local,
    }),
    adoptBatch: new AdoptBatchUseCase({ adopt: { execute: (input) => app.adoptRepository.execute(input) }, migrate: { execute: (input) => app.migrateMirror.execute(input) }, records, catalog, connectors, clock, api: connectors }),
    issues: new IssuesUseCase({ catalog, connectors, api: connectors }),
    collaborators: new CollaboratorsUseCase({ catalog, connectors, api: connectors }),
    repositorySettings: new RepositorySettingsUseCase({ catalog, connectors, api: connectors, repositories, lock }),
  };
  const app = withActivity(raw, activity, clock, connectors);
  const startedAt = new Date().toISOString();
  const health = diskHealth(config.dataDir);
  let gitVersion: Promise<string> | null = null;
  // Lo que la página de Ajustes muestra de la instalación. Nunca contraseñas ni tokens.
  const settings = async () => ({
    version: VERSION,
    local,
    desktop: Boolean(parts.desktop),
    startedAt,
    node: process.version,
    git: await (gitVersion ??= runGit(['--version']).then((r) => r.stdout.trim().replace(/^git version /, ''))),
    serverUrl: config.serverUrl,
    publicUrl: config.publicUrl,
    dataDir: config.dataDir,
    storage: config.storage,
    diskHealthy: await health(),
    reconcile: { everySeconds: config.reconcileMs / 1000, pollMinutes: config.pollMs / 60_000, last: app.reconcile.lastRun() },
    email: config.email ? { host: config.email.host, port: config.email.port, secure: config.email.secure, from: config.email.from, to: config.email.to } : null,
    token: { source: secrets.apiTokenFile ? 'file' : 'env', file: secrets.apiTokenFile },
    limits: { maxPushBytes: config.maxPushBytes, gitTimeoutSeconds: config.gitTimeoutMs / 1000 },
    log: { format: config.logFormat, level: config.logLevel },
    localRoots: config.localRoots,
  });
  const auth = new HttpAuth({ apiToken: secrets.apiToken, hookToken: secrets.hookToken, ...(parts.sessionTtlMs ? { sessionTtlMs: parts.sessionTtlMs } : {}) });
  const server = createHttpServer({
    app,
    webDir: WEB_DIR,
    auth,
    allowedHosts: config.allowedHosts,
    trustProxy: config.trustProxy,
    git: { projectRoot: reposDir, maxPushBytes: config.maxPushBytes, baseUrl },
    health,
    settings,
    info: { version: VERSION, local: isLoopback(config.host), publicUrl: config.publicUrl, storage: config.storage, desktop: Boolean(parts.desktop) },
    ...(parts.desktop ? { desktop: parts.desktop } : {}),
    logError: (error: unknown) => logger.error('Error interno', { event: 'internal_error', error }),
    // Las comprobaciones de salud de la plataforma llegan cada pocos segundos: solo en el nivel debug.
    logRequest: (r) => (r.path === '/healthz' ? logger.debug : logger.info)('Petición', { event: 'http', ...r }),
  });
  server.once('close', close);
  return { app, server, connectors, logger, auth, close };
}
