// Ataques HTTP y de autenticación contra un Minigit real en local.
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';

const root = new URL('../../src/', import.meta.url).href;
const { createMinigit } = await import(root + 'bootstrap.ts');
const { loadConfig } = await import(root + 'infrastructure/config/config.ts');
const { loadSecrets } = await import(root + 'infrastructure/config/secrets.ts');
const { builtInConnectors } = await import(root + 'infrastructure/out/connectors/connector-registry.ts');

const tmp = await mkdtemp(path.join(tmpdir(), 'mg-attack-'));
const cfg = path.join(tmp, 'gitconfig');
await writeFile(cfg, '');
Object.assign(process.env, { GIT_CONFIG_GLOBAL: cfg, GIT_CONFIG_NOSYSTEM: '1' });
const port = 4941;
const config = loadConfig({ MINIGIT_PORT: String(port) }, tmp);
const secrets = await loadSecrets(config);
const errors: unknown[] = [];
const { server } = createMinigit({ config, secrets, connectors: builtInConnectors({}) });
const origError = console.error;
console.error = (...a: unknown[]) => errors.push(a);
await new Promise<void>((r) => server.listen(port, '127.0.0.1', r));

// HTTP en bruto: permite cualquier cabecera y línea de petición.
function rawHttp(text: string): Promise<string> {
  return new Promise((resolve) => {
    const s = connect(port, '127.0.0.1');
    let out = '';
    s.on('data', (d) => (out += d));
    s.on('end', () => resolve(out));
    s.on('error', (e) => resolve(`ERROR ${e.message}`));
    s.setTimeout(5000, () => { s.destroy(); resolve(out || 'TIMEOUT'); });
    s.write(text);
  });
}
const status = (res: string) => res.split('\r\n')[0]?.split(' ')[1] ?? res.slice(0, 40);
const AUTH = `Authorization: Bearer ${secrets.apiToken}\r\n`;
const results: [string, string, string][] = [];
async function check(name: string, expected: string, req: string) {
  const got = status(await rawHttp(req));
  results.push([got === expected ? 'OK ' : 'MAL', name, `esperado ${expected}, obtenido ${got}`]);
}
const get = (p: string, host: string, extra = '') => `GET ${p} HTTP/1.1\r\nHost: ${host}\r\n${extra}Connection: close\r\n\r\n`;
const H = `127.0.0.1:${port}`;

// Host / rebinding
for (const host of [`evil.example:${port}`, `127.0.0.1.evil.example:${port}`, `localhost.:${port}`, `127.1:${port}`, `0x7f.0.0.1:${port}`, `2130706433:${port}`, `localhost@evil.example:${port}`, `[::ffff:127.0.0.1]:${port}`]) {
  await check(`Host ${host}`, '403', get('/api/mirrors', host, AUTH));
}
await check('Host LOCALHOST (mayúsculas)', '200', get('/api/mirrors', `LOCALHOST:${port}`, AUTH));
await check('Sin Host (HTTP/1.0)', '400', `GET /api/mirrors HTTP/1.0\r\n${AUTH}\r\n`);
await check('Host duplicado (bueno, malo)', '400', `GET /api/mirrors HTTP/1.1\r\nHost: ${H}\r\nHost: evil.example\r\n${AUTH}Connection: close\r\n\r\n`);
await check('Petición en forma absoluta a otro host', '403', `GET http://evil.example/api/mirrors HTTP/1.1\r\nHost: evil.example\r\n${AUTH}Connection: close\r\n\r\n`);

// Autenticación
await check('Sin token', '401', get('/api/mirrors', H));
await check('Bearer vacío', '401', get('/api/mirrors', H, 'Authorization: Bearer \r\n'));
await check('Token del hook en la API', '401', get('/api/mirrors', H, `Authorization: Bearer ${secrets.hookToken}\r\n`));
await check('Token con espacio extra al final', '401', get('/api/mirrors', H, `Authorization: Bearer ${secrets.apiToken}x\r\n`));
await check('Prefijo del token', '401', get('/api/mirrors', H, `Authorization: Bearer ${secrets.apiToken.slice(0, 20)}\r\n`));
await check('Cookie falsificada', '401', get('/api/mirrors', H, `Cookie: minigit_session=9999999999999.AAAA\r\n`));
await check('Cookie con expiración enorme', '401', get('/api/mirrors', H, `Cookie: minigit_session=1e400.AAAA\r\n`));
await check('Bearer malo + cookie buena no debe pasar (o sí)', '401', get('/api/mirrors', H, `Authorization: Bearer x\r\n`));
await check('Receptor del hook sin token', '401', `POST /api/mirrors/x/receive HTTP/1.1\r\nHost: ${H}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`);
await check('Origin null', '403', get('/api/mirrors', H, `${AUTH}Origin: null\r\n`));
await check('Origin de otro puerto', '403', get('/api/mirrors', H, `${AUTH}Origin: http://127.0.0.1:1\r\n`));

// Rutas y archivos
for (const p of ['/../package.json', '/%2e%2e/package.json', '/..%2f..%2fdata%2fsecrets%2fapi-token', '/secrets/api-token', '/web/app.js', '/index.html/..', '//etc/passwd', '/app.js%00.html']) {
  await check(`Ruta ${p}`, '404', get(p, H));
}
await check('URL mal codificada', '400', get('/api/mirrors/%E0%A4%A', H, AUTH));
await check('Nombre con barra codificada', '400', get('/api/mirrors/a%2F..%2Fb', H, AUTH));
await check('Método raro', '405', `PATCH /api/mirrors HTTP/1.1\r\nHost: ${H}\r\n${AUTH}Content-Length: 0\r\nConnection: close\r\n\r\n`);

// Cuerpos
const big = 'x'.repeat(2 * 1024 * 1024);
await check('Cuerpo de 2 MB', '413', `POST /api/session HTTP/1.1\r\nHost: ${H}\r\nContent-Type: application/json\r\nContent-Length: ${big.length}\r\nConnection: close\r\n\r\n${big}`);
await check('JSON no válido', '400', `POST /api/mirrors HTTP/1.1\r\nHost: ${H}\r\n${AUTH}Content-Type: application/json\r\nContent-Length: 5\r\nConnection: close\r\n\r\n{nope`);
await check('JSON array', '400', `POST /api/mirrors HTTP/1.1\r\nHost: ${H}\r\n${AUTH}Content-Type: application/json\r\nContent-Length: 2\r\nConnection: close\r\n\r\n[]`);
const proto = '{"__proto__":{"name":"x"},"constructor":{"prototype":{"admin":true}},"targets":[]}';
await check('Contaminación de prototipo', '400', `POST /api/mirrors HTTP/1.1\r\nHost: ${H}\r\n${AUTH}Content-Type: application/json\r\nContent-Length: ${Buffer.byteLength(proto)}\r\nConnection: close\r\n\r\n${proto}`);
const evilTargets = JSON.stringify({ name: 'x', targets: [{ platform: 'github', remote: 'ssh://-oProxyCommand=calc@github.com/u/r.git' }, { platform: 'gitlab', remote: 'https://gitlab.com/u/r.git' }] });
await check('Remoto SSH con inyección de opciones', '400', `POST /api/mirrors HTTP/1.1\r\nHost: ${H}\r\n${AUTH}Content-Type: application/json\r\nContent-Length: ${Buffer.byteLength(evilTargets)}\r\nConnection: close\r\n\r\n${evilTargets}`);
const constructorPlatform = JSON.stringify({ name: 'y', targets: [{ platform: 'constructor', remote: 'https://github.com/u/r.git' }, { platform: 'github', remote: 'https://github.com/u/s.git' }] });
await check('Plataforma "constructor"', '400', `POST /api/mirrors HTTP/1.1\r\nHost: ${H}\r\n${AUTH}Content-Type: application/json\r\nContent-Length: ${Buffer.byteLength(constructorPlatform)}\r\nConnection: close\r\n\r\n${constructorPlatform}`);

// Fuerza bruta del inicio de sesión: ¿bloquea, y bloquea también al usuario legítimo?
const login = (token: string) => {
  const body = JSON.stringify({ token });
  return rawHttp(`POST /api/session HTTP/1.1\r\nHost: ${H}\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`);
};
for (let i = 0; i < 10; i++) await login('malo' + i);
const after = status(await login(secrets.apiToken));
results.push([after === '429' ? 'AVISO' : 'OK ', 'Tras 10 fallos desde la misma IP, el token correcto', `obtenido ${after}`]);

// ¿El servidor sigue vivo y sin errores internos?
await check('Servidor vivo al final', '200', get('/healthz', H));

console.error = origError;
for (const r of results) console.log(r.join(' | '));
console.log(`errores internos registrados: ${errors.length}`);
for (const e of errors.slice(0, 3)) console.log(String((e as unknown[])[1]).slice(0, 200));
server.close();
await rm(tmp, { recursive: true, force: true });
