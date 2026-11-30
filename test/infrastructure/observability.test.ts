import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createMinigit } from '../../src/bootstrap.ts';
import { loadConfig } from '../../src/infrastructure/config/config.ts';
import { diskHealth } from '../../src/infrastructure/config/health.ts';
import { createLogger } from '../../src/infrastructure/config/logger.ts';
import { loadSecrets, type Secrets } from '../../src/infrastructure/config/secrets.ts';
import { LocalConnector } from '../support/local-connector.ts';

describe('registro estructurado', () => {
  const capture = (format: 'json' | 'text', level: 'debug' | 'info' | 'warn' | 'error' = 'info') => {
    const lines: string[] = [];
    const logger = createLogger({
      format,
      level,
      secrets: () => ['token-muy-secreto-123'],
      write: (line) => lines.push(line),
      now: () => new Date('2026-01-01T10:00:00Z'),
    });
    return { lines, logger };
  };

  it('en JSON, una línea por evento con hora, nivel, mensaje y campos', () => {
    const { lines, logger } = capture('json');
    logger.info('Petición', { event: 'http', status: 200, ms: 3 });
    assert.deepEqual(JSON.parse(lines[0]!), { time: '2026-01-01T10:00:00.000Z', level: 'info', msg: 'Petición', event: 'http', status: 200, ms: 3 });
  });

  it('respeta el nivel mínimo', () => {
    const { lines, logger } = capture('json', 'warn');
    logger.debug('a');
    logger.info('b');
    logger.warn('c');
    logger.error('d');
    assert.deepEqual(lines.map((l) => JSON.parse(l).msg), ['c', 'd']);
  });

  it('oculta los secretos y no deja que un dato externo parta la línea', () => {
    const { lines, logger } = capture('text');
    logger.warn('fallo con token-muy-secreto-123', { detail: 'línea 1\nFALSA ENTRADA\u001b[31m', nested: { t: 'token-muy-secreto-123' } });
    assert.equal(lines.length, 1);
    assert.ok(!lines[0]!.includes('token-muy-secreto-123'));
    assert.ok(!/[\n\u001b]/.test(lines[0]!));
    assert.match(lines[0]!, /^2026-01-01T10:00:00\.000Z WARN  fallo con \*\*\*/);
  });

  it('los errores salen con su traza', () => {
    const { lines, logger } = capture('json');
    logger.error('Error interno', { error: new Error('se rompió') });
    assert.match(JSON.parse(lines[0]!).error, /Error: se rompió/);
  });
});

describe('comprobación de salud del disco', () => {
  let tmp: string;
  before(async () => {
    tmp = await mkdtemp(path.join(tmpdir(), 'minigit salud '));
  });
  after(() => rm(tmp, { recursive: true, force: true }));

  it('sana si puede escribir; enferma si no (y lo recuerda unos segundos)', async () => {
    assert.equal(await diskHealth(tmp)(), true);
    // Un archivo donde debería estar la carpeta: no se puede escribir dentro.
    const blocked = path.join(tmp, 'no-es-carpeta');
    await writeFile(blocked, 'x');
    const check = diskHealth(blocked, { ttlMs: 60_000 });
    assert.equal(await check(), false);
    assert.equal(await check(), false);
  });
});

describe('/healthz y registro de peticiones en el servidor', () => {
  let tmp: string;
  let secrets: Secrets;
  const lines: string[] = [];

  before(async () => {
    tmp = await mkdtemp(path.join(tmpdir(), 'minigit observabilidad '));
  });
  after(() => rm(tmp, { recursive: true, force: true }));

  // Con JSON: la prueba quita la carpeta de datos con el servidor en marcha, y Windows no deja borrar una
  // base de datos abierta.
  const start = async (dataDir: string) => {
    const config = loadConfig({ MINIGIT_DATA_DIR: dataDir, MINIGIT_STORAGE: 'json' }, tmp);
    secrets = await loadSecrets(config);
    const logger = createLogger({ format: 'json', level: 'debug', secrets: () => [secrets.apiToken], write: (l) => lines.push(l) });
    const { server } = createMinigit({ config, secrets, logger, connectors: [new LocalConnector('uno', 'Uno'), new LocalConnector('dos', 'Dos')] });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    return { server, base: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
  };

  it('registra cada petición sin la consulta de la URL ni el token', async () => {
    const { server, base } = await start('datos');
    await fetch(`${base}/api/mirrors?secreto=abc`, { headers: { Authorization: `Bearer ${secrets.apiToken}` } });
    await new Promise((resolve) => setTimeout(resolve, 50));
    server.close();
    const http = lines.map((l) => JSON.parse(l)).filter((l) => l.event === 'http');
    const entry = http.find((l) => l.path === '/api/mirrors');
    assert.ok(entry, lines.join('\n'));
    assert.equal(entry.status, 200);
    assert.equal(entry.method, 'GET');
    assert.equal(typeof entry.ms, 'number');
    assert.ok(!lines.join('\n').includes('secreto=abc'));
    assert.ok(!lines.join('\n').includes(secrets.apiToken));
  });

  it('/healthz responde 503 si no puede escribir en los datos', async () => {
    const { server, base } = await start('datos-2');
    assert.equal((await fetch(`${base}/healthz`)).status, 200);
    server.close();
    const broken = await start('datos-3');
    // La carpeta de datos deja de ser escribible: se sustituye por un archivo.
    await rm(path.join(tmp, 'datos-3'), { recursive: true, force: true });
    await writeFile(path.join(tmp, 'datos-3'), 'x');
    const res = await fetch(`${broken.base}/healthz`);
    assert.equal(res.status, 503);
    assert.equal(await res.text(), 'sin disco');
    broken.server.close();
  });
});
