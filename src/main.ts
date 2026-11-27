import { createMinigit } from './bootstrap.ts';
import { isLoopback, loadConfig } from './infrastructure/config/config.ts';
import { acquireDataLock } from './infrastructure/config/data-lock.ts';
import { createLogger } from './infrastructure/config/logger.ts';
import { loadSecrets } from './infrastructure/config/secrets.ts';
import { checkTools } from './infrastructure/config/tools.ts';
import { ReconcileScheduler } from './infrastructure/in/scheduler/reconcile-scheduler.ts';
import { builtInConnectors } from './infrastructure/out/connectors/connector-registry.ts';

// Un error de configuración se muestra como un mensaje, sin la traza de Node.
function abort(message: string): never {
  console.error(`Minigit no arranca: ${message}`);
  process.exit(1);
}

try {
  const config = loadConfig(process.env, process.cwd());
  // Los secretos se conocen más tarde; el registro los oculta en cuanto existen.
  const known: string[] = [];
  const logger = createLogger({ format: config.logFormat, level: config.logLevel, secrets: () => known });
  process.on('unhandledRejection', (error) => logger.error('Promesa rechazada sin tratar', { event: 'internal_error', error }));

  // Expuesto a la red, el token tiene que venir de un secreto del despliegue: uno generado aquí nadie lo conocería.
  if (!isLoopback(config.host) && !config.apiToken) {
    abort('escucha fuera de este equipo y falta MINIGIT_API_TOKEN (mínimo 32 caracteres).');
  }

  const { warnings } = checkTools();
  for (const warning of warnings) logger.warn(`Aviso: ${warning}`, { event: 'tools' });

  const lock = await acquireDataLock(config.dataDir, { onWait: (message) => logger.warn(`Aviso: ${message}`, { event: 'data_lock' }) });
  process.once('exit', () => lock.release());

  const secrets = await loadSecrets(config);
  const connectorList = builtInConnectors(process.env);
  known.push(secrets.apiToken, secrets.hookToken, ...connectorList.flatMap((c) => c.secrets));
  const { app, server, connectors } = createMinigit({ config, connectors: connectorList, secrets, logger });
  const { recovered } = await app.recoverInterrupted.execute();
  if (recovered.length > 0) {
    logger.warn(`Recuperados tras una parada a mitad de una operación: ${recovered.join(', ')}`, { event: 'recovered', mirrors: recovered });
  }

  // Puesta al día periódica: reintentos, lo que llegó sin replicarse y cambios en las plataformas.
  const scheduler = new ReconcileScheduler({
    reconcile: app.reconcile,
    intervalMs: config.reconcileMs,
    pollEveryMs: config.pollMs,
    onReport: (r) => {
      const fields = { event: 'reconcile', retried: r.retried, synced: r.synced, pulled: r.pulled, errors: r.errors.length };
      if (r.retried || r.synced || r.pulled) {
        logger.info(`Puesta al día: ${r.retried} reintentos, ${r.synced} ramas replicadas, ${r.pulled} cambios traídos de las plataformas.`, fields);
      } else {
        logger.debug('Puesta al día sin cambios', fields);
      }
      for (const e of r.errors) logger.warn(`Aviso: ${e}`, { event: 'reconcile_error' });
    },
    onError: (error) => logger.error('La puesta al día falló', { event: 'reconcile_failed', error }),
  });

  server.on('error', (error: NodeJS.ErrnoException) =>
    abort(error.code === 'EADDRINUSE' ? `el puerto ${config.port} ya está en uso.` : error.message),
  );
  server.listen(config.port, config.host, () => {
    logger.info(`Minigit escuchando en ${config.serverUrl}`, {
      event: 'started',
      url: config.serverUrl,
      dataDir: config.dataDir,
      allowedHosts: config.allowedHosts,
      trustProxy: config.trustProxy,
      token: secrets.apiTokenFile ? `en ${secrets.apiTokenFile}` : 'MINIGIT_API_TOKEN',
      connectors: connectors.list().map((c) => `${c.id}:${c.configured ? 'con credenciales' : 'sin credenciales'}`),
    });
    scheduler.start();
  });

  // Las plataformas de despliegue paran el servicio con SIGTERM: se deja de aceptar peticiones y se
  // espera a que terminen las que están en curso.
  process.once('SIGTERM', () => {
    logger.info('Parando (SIGTERM)', { event: 'stopping' });
    void scheduler.stop();
    server.close(() => process.exit(0));
  });
  // Ctrl+C en local: sale de forma ordenada para liberar el bloqueo de la carpeta de datos.
  process.once('SIGINT', () => process.exit(0));
} catch (error) {
  abort(error instanceof Error ? error.message : String(error));
}
