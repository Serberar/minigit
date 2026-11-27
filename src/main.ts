import { createMinigit } from './bootstrap.ts';
import { isLoopback, loadConfig } from './infrastructure/config/config.ts';
import { acquireDataLock } from './infrastructure/config/data-lock.ts';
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

  // Expuesto a la red, el token tiene que venir de un secreto del despliegue: uno generado aquí nadie lo conocería.
  if (!isLoopback(config.host) && !config.apiToken) {
    abort('escucha fuera de este equipo y falta MINIGIT_API_TOKEN (mínimo 32 caracteres).');
  }

  const { warnings } = checkTools();
  for (const warning of warnings) console.warn(`Aviso: ${warning}`);

  const lock = await acquireDataLock(config.dataDir, { onWait: (message) => console.warn(`Aviso: ${message}`) });
  process.once('exit', () => lock.release());

  const secrets = await loadSecrets(config);
  const { app, server, connectors } = createMinigit({ config, connectors: builtInConnectors(process.env), secrets });
  const { recovered } = await app.recoverInterrupted.execute();
  if (recovered.length > 0) console.warn(`Recuperados tras una parada a mitad de una operación: ${recovered.join(', ')}`);

  // Puesta al día periódica: reintentos, lo que llegó sin replicarse y cambios en las plataformas.
  const scheduler = new ReconcileScheduler({
    reconcile: app.reconcile,
    intervalMs: config.reconcileMs,
    pollEveryMs: config.pollMs,
    onReport: (r) => {
      if (r.retried || r.synced || r.pulled) {
        console.log(`Puesta al día: ${r.retried} reintentos, ${r.synced} ramas replicadas, ${r.pulled} cambios traídos de las plataformas.`);
      }
      for (const e of r.errors) console.warn(`Aviso: ${e}`);
    },
    onError: (error) => console.error('[minigit] puesta al día:', error),
  });

  server.on('error', (error: NodeJS.ErrnoException) =>
    abort(error.code === 'EADDRINUSE' ? `el puerto ${config.port} ya está en uso.` : error.message),
  );
  server.listen(config.port, config.host, () => {
    console.log(`Minigit escuchando en ${config.serverUrl}`);
    console.log(`Datos en ${config.dataDir}`);
    console.log(`Hosts permitidos: ${config.allowedHosts.join(', ')}`);
    if (config.trustProxy) console.log('Detrás de un proxy: la dirección del cliente se toma de X-Forwarded-For.');
    console.log(secrets.apiTokenFile ? `Token de acceso: está en ${secrets.apiTokenFile}` : 'Token de acceso: el de MINIGIT_API_TOKEN');
    for (const c of connectors.list()) {
      console.log(`Conector ${c.label}: ${c.configured ? 'con credenciales' : 'sin credenciales (solo remotos públicos)'}`);
    }
    scheduler.start();
  });

  // Las plataformas de despliegue paran el servicio con SIGTERM: se deja de aceptar peticiones y se
  // espera a que terminen las que están en curso.
  process.once('SIGTERM', () => {
    void scheduler.stop();
    server.close(() => process.exit(0));
  });
  // Ctrl+C en local: sale de forma ordenada para liberar el bloqueo de la carpeta de datos.
  process.once('SIGINT', () => process.exit(0));
} catch (error) {
  abort(error instanceof Error ? error.message : String(error));
}
