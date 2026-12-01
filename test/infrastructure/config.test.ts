import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { loadConfig, MAX_GIT_TIMEOUT_SECONDS } from '../../src/infrastructure/config/config.ts';

describe('configuración', () => {
  it('valores por defecto seguros', () => {
    const c = loadConfig({}, '/srv');
    assert.equal(c.host, '127.0.0.1');
    assert.equal(c.port, 4000);
    assert.equal(c.gitTimeoutMs, 600_000);
    assert.equal(c.apiToken, undefined);
    assert.equal(c.reconcileMs, 60_000);
    assert.equal(c.pollMs, 600_000);
    assert.equal(c.logFormat, 'text');
    assert.equal(c.logLevel, 'info');
    assert.deepEqual([...c.allowedHosts].sort(), ['127.0.0.1', '[::1]', 'localhost']);
  });

  it('rechaza puertos, tiempos y tokens imposibles', () => {
    for (const env of [
      { MINIGIT_PORT: '0' },
      { MINIGIT_PORT: '70000' },
      { MINIGIT_PORT: 'abc' },
      { MINIGIT_GIT_TIMEOUT: '0' },
      { MINIGIT_GIT_TIMEOUT: String(MAX_GIT_TIMEOUT_SECONDS + 1) },
      { MINIGIT_GIT_TIMEOUT: '3000000' },
      { MINIGIT_API_TOKEN: 'corto' },
      { MINIGIT_RECONCILE_SECONDS: '5' },
      { MINIGIT_RECONCILE_SECONDS: '1.5' },
      { MINIGIT_POLL_MINUTES: '-1' },
      { MINIGIT_POLL_MINUTES: '99999' },
      { MINIGIT_LOG_FORMAT: 'xml' },
      { MINIGIT_LOG_LEVEL: 'todo' },
      { MINIGIT_ALLOWED_HOSTS: 'http://[mal' },
    ]) {
      assert.throws(() => loadConfig(env, '/srv'), Error, JSON.stringify(env));
    }
    assert.equal(loadConfig({ MINIGIT_GIT_TIMEOUT: String(MAX_GIT_TIMEOUT_SECONDS) }, '/srv').gitTimeoutMs, MAX_GIT_TIMEOUT_SECONDS * 1000);
  });

  it('puesta al día: intervalos configurables y consulta desactivable', () => {
    const c = loadConfig({ MINIGIT_RECONCILE_SECONDS: '30', MINIGIT_POLL_MINUTES: '0' }, '/srv');
    assert.equal(c.reconcileMs, 30_000);
    assert.equal(c.pollMs, 0);
  });

  it('registro: JSON en producción, configurable', () => {
    assert.equal(loadConfig({ NODE_ENV: 'production' }, '/srv').logFormat, 'json');
    const c = loadConfig({ NODE_ENV: 'production', MINIGIT_LOG_FORMAT: 'TEXT', MINIGIT_LOG_LEVEL: 'debug' }, '/srv');
    assert.equal(c.logFormat, 'text');
    assert.equal(c.logLevel, 'debug');
  });

  it('admite los nombres de host configurados', () => {
    const c = loadConfig({ MINIGIT_ALLOWED_HOSTS: 'Git.Midominio.com, otro.example:8080' }, '/srv');
    assert.ok(c.allowedHosts.includes('git.midominio.com'));
    assert.ok(c.allowedHosts.includes('otro.example'));
  });
});
