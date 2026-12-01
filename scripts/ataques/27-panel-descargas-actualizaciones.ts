// Ataques a lo último: la carpeta de trabajo, descargar, cambiar archivado o privado desde el panel, ocultar,
// la espera del progreso de "Este equipo", la firma de los commits y las actualizaciones. Invariantes: ningún
// error 5xx ni error interno en el registro, nada se escribe fuera de la carpeta de trabajo, la configuración de
// git no se corrompe, el servidor sigue respondiendo y una actualización alterada nunca se instala.
import { createHash } from 'node:crypto';
import { existsSync, readdirSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const root = new URL('../../', import.meta.url).href;
const { createMinigit } = await import(root + 'src/bootstrap.ts');
const { loadConfig } = await import(root + 'src/infrastructure/config/config.ts');
const { loadSecrets } = await import(root + 'src/infrastructure/config/secrets.ts');
const { createLogger } = await import(root + 'src/infrastructure/config/logger.ts');
const { runGit } = await import(root + 'src/infrastructure/out/git/run-git.ts');
const { Updater, isNewer } = await import(root + 'src/infrastructure/config/updater.ts');
const { LocalConnector } = await import(root + 'test/support/local-connector.ts');

const tmp = await mkdtemp(path.join(tmpdir(), 'mg-r27-'));
const gitconfig = path.join(tmp, 'gitconfig');
await writeFile(gitconfig, '[user]\n\tname = Ana\n\temail = ana@x.example\n[core]\n\tautocrlf = false\n');
Object.assign(process.env, { GIT_CONFIG_GLOBAL: gitconfig, GIT_CONFIG_NOSYSTEM: '1' });
const internal: string[] = [];
const port = 4997;
const base = `http://127.0.0.1:${port}`;
const config = loadConfig({ MINIGIT_PORT: String(port), MINIGIT_DATA_DIR: 'data', MINIGIT_LOCAL_ROOTS: 'disco' }, tmp);
const secrets = await loadSecrets(config);
const { server, close } = createMinigit({
  config,
  secrets,
  gitProtocols: ['file'],
  logger: createLogger({ format: 'text', level: 'error', write: (l: string) => void internal.push(l) }),
  connectors: [new LocalConnector('uno', 'Uno'), new LocalConnector('dos', 'Dos')],
});
await new Promise<void>((r) => server.listen(port, '127.0.0.1', r));
const g = (cwd: string, ...a: string[]) => runGit(a, { cwd });
const auth = { Authorization: `Bearer ${secrets.apiToken}`, 'Content-Type': 'application/json' };
const problems: string[] = [];
const statuses: number[] = [];
const call = async (method: string, p: string, body?: unknown) => {
  const res = await fetch(`${base}${p}`, { method, headers: auth, ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }) }).catch(() => null);
  if (!res) return { status: 0, json: null as any };
  statuses.push(res.status);
  return { status: res.status, json: (await res.json().catch(() => null)) as any };
};
const expect = (what: string, got: number, ok: (s: number) => boolean) => {
  if (!ok(got)) problems.push(`${what}: ${got}`);
};
const is4xx = (s: number) => s >= 400 && s < 500;

// Un espejo con contenido y una "plataforma" con un repositorio que no está en Minigit.
await mkdir(path.join(tmp, 'disco'), { recursive: true });
for (const p of ['uno', 'dos']) await g(tmp, 'init', '-q', '--bare', '--initial-branch=main', path.join(tmp, 'r', `${p}.git`));
await call('POST', '/api/mirrors', { name: 'web', targets: ['uno', 'dos'].map((p) => ({ platform: p, remote: path.join(tmp, 'r', `${p}.git`) })) });
const w = path.join(tmp, 'w');
await g(tmp, 'init', '-q', '--initial-branch=main', w);
await writeFile(path.join(w, 'a.txt'), 'hola\n');
await g(w, 'add', '.');
await g(w, 'commit', '-q', '-m', 'uno');
await g(w, 'push', '-q', path.join(tmp, 'data', 'repos', 'web.git'), 'main');
const suelto = path.join(tmp, 'r', 'suelto.git');
await g(tmp, 'init', '-q', '--bare', '--initial-branch=main', suelto);
await g(w, 'push', '-q', suelto, 'main');

// 1. Descargar sin carpeta de trabajo, y carpetas de trabajo que no valen.
expect('descargar sin carpeta de trabajo', (await call('POST', '/api/local/download', { mirror: 'web' })).status, is4xx);
const file = path.join(tmp, 'un-archivo.txt');
await writeFile(file, 'x');
for (const bad of ['C:/', 'C:\\', '/', 'relativa', 'C:/Windows', 'C:\\Program Files', path.join(tmp, 'no-existe'), file, '', 'x'.repeat(5000), 'C:/a\u0000b', '\\\\servidor\\compartida']) {
  expect(`carpeta de trabajo ${JSON.stringify(bad).slice(0, 40)}`, (await call('POST', '/api/local/work-folder', { path: bad })).status, is4xx);
}
expect('carpeta de trabajo sin campo', (await call('POST', '/api/local/work-folder', {})).status, is4xx);
expect('carpeta de trabajo con JSON roto', (await call('POST', '/api/local/work-folder', '{"path":')).status, is4xx);
const work = path.join(tmp, 'trabajo');
await mkdir(work);
expect('carpeta de trabajo válida', (await call('POST', '/api/local/work-folder', { path: work })).status, (s) => s === 200);

// 2. Descargas con nombres peligrosos: nada fuera de la carpeta de trabajo.
for (const name of ['..', '../fuera', '..\\fuera', 'a/b', 'a\\b', 'C:\\x', '/x', 'con', 'NUL', 'com1', 'x.', 'lpt9.txt', '.git', '.GIT', 'a:b', 'x'.repeat(300), '\u0000']) {
  const r = await call('POST', '/api/local/download', { mirror: 'web', name });
  // Ninguno de estos nombres vale: o se rechaza, o Windows lo convertiría en otra cosa.
  expect(`descargar con nombre ${JSON.stringify(name).slice(0, 30)}`, r.status, is4xx);
}
const outside = readdirSync(tmp).filter((f) => !['data', 'disco', 'r', 'w', 'trabajo', 'gitconfig', 'un-archivo.txt'].includes(f));
if (outside.length) problems.push(`se escribió fuera de la carpeta de trabajo: ${outside.join(', ')}`);
const ok = await call('POST', '/api/local/download', { mirror: 'web' });
expect('descargar un proyecto', ok.status, (s) => s === 201);
expect('descargarlo otra vez (ya existe)', (await call('POST', '/api/local/download', { mirror: 'web' })).status, is4xx);
expect('descargar un proyecto que no existe', (await call('POST', '/api/local/download', { mirror: 'no-existe' })).status, is4xx);
expect('descargar con nombre de proyecto raro', (await call('POST', '/api/local/download', { mirror: '../../etc' })).status, is4xx);
expect('descargar de una cuenta', (await call('POST', '/api/local/download', { platform: 'uno', remote: suelto })).status, (s) => s === 201);
expect('descargar de una cuenta que no existe', (await call('POST', '/api/local/download', { platform: 'nada', remote: suelto })).status, is4xx);
expect('descargar una dirección relativa', (await call('POST', '/api/local/download', { platform: 'uno', remote: '../r/suelto.git' })).status, is4xx);
expect('descargar con opciones de git', (await call('POST', '/api/local/download', { platform: 'uno', remote: '--upload-pack=calc' })).status, is4xx);
expect('descargar sin nada', (await call('POST', '/api/local/download', {})).status, is4xx);
if (existsSync(path.join(work, 'web', '.git')) !== true) problems.push('la descarga no está en la carpeta de trabajo');

// 3. La carpeta de trabajo desaparece: buscar y descargar lo dicen, sin errores internos.
await rm(work, { recursive: true, force: true });
const after = await call('POST', '/api/local/download', { mirror: 'web' });
expect('descargar con la carpeta de trabajo borrada', after.status, is4xx);

// 4. La espera del progreso: valores raros y muchas a la vez mientras se busca.
for (const v of ['-1', 'abc', '1e12', '99999999999999999999', '0', '']) expect(`espera=${v}`, (await call('GET', `/api/local/projects?espera=${v}`)).status, (s) => s === 200);
await call('POST', '/api/local/scan');
const t0 = Date.now();
const waits = await Promise.all(Array.from({ length: 60 }, () => call('GET', '/api/local/projects?espera=10000')));
if (waits.some((r) => r.status !== 200)) problems.push('alguna espera falló');
if (Date.now() - t0 > 15_000) problems.push(`60 esperas a la vez tardaron ${Date.now() - t0} ms`);

// 5. Cambiar archivado o privado, y ocultar, con datos malos.
expect('cambiar sin nada', (await call('POST', '/api/projects/change', { mirror: 'web' })).status, is4xx);
expect('cambiar con texto', (await call('POST', '/api/projects/change', { mirror: 'web', archived: 'sí' })).status, is4xx);
expect('cambiar un proyecto que no existe', (await call('POST', '/api/projects/change', { mirror: 'nada', archived: true })).status, is4xx);
expect('cambiar un repositorio de otra cuenta', (await call('POST', '/api/projects/change', { platform: 'uno', remote: 'https://dos.example/x.git', private: true })).status, is4xx);
expect('ocultar 1001', (await call('POST', '/api/projects/hide', { remotes: Array.from({ length: 1001 }, (_, i) => `r${i}`), hidden: true })).status, is4xx);
expect('ocultar con números', (await call('POST', '/api/projects/hide', { remotes: [1, 2], hidden: true })).status, is4xx);
expect('ocultar uno enorme', (await call('POST', '/api/projects/hide', { remotes: ['x'.repeat(5000)], hidden: true })).status, is4xx);
expect('ocultar sin hidden', (await call('POST', '/api/projects/hide', { remotes: ['a'] })).status, is4xx);

// 6. La firma de los commits: nada que rompa la configuración de git.
for (const bad of [{ name: 'Ana\n[core]\n\tsshCommand = calc', email: 'a@b' }, { name: 'Ana', email: 'a@b\n[x]' }, { name: '', email: 'a@b' }, { name: 'Ana', email: '' }, { name: 'x'.repeat(500), email: 'a@b' }, { name: 'Ana "x"', email: 'a@b' }]) {
  expect(`firma ${JSON.stringify(bad).slice(0, 40)}`, (await call('POST', '/api/local/identity', bad)).status, is4xx);
}
expect('firma válida con acentos', (await call('POST', '/api/local/identity', { name: 'Ana Muñoz', email: 'ana@x.example' })).status, (s) => s === 200);
const cfg = await readFile(gitconfig, 'utf8');
if (/sshCommand|\[x\]/.test(cfg) || !/autocrlf = false/.test(cfg)) problems.push(`la configuración de git cambió de más: ${cfg}`);

// 7. Rutas de escritorio sin la app de escritorio.
expect('actualizaciones sin app de escritorio', (await call('GET', '/api/desktop/update')).status, (s) => s === 404);

// 8. Actualizaciones: respuestas raras o maliciosas del servidor de versiones; nunca se instala algo alterado.
const exe = Buffer.from('MZ bueno');
const sha = createHash('sha256').update(exe).digest('hex');
const installed: string[] = [];
const fake = (latest: unknown, body: Buffer | (() => Response) = exe) =>
  (async (url: string | URL | Request) => {
    if (String(url).includes('latest')) return typeof latest === 'string' ? new Response(latest, { status: 200 }) : new Response(JSON.stringify(latest), { status: 200 });
    return typeof body === 'function' ? body() : new Response(body, { status: 200 });
  }) as typeof fetch;
const make = (f: typeof fetch) => new Updater({ current: '0.2.1', latestUrl: 'https://x.example/latest', downloadDir: path.join(tmp, 'act'), selfInstall: true, runInstaller: (f2: string) => void installed.push(f2), fetch: f });
const asset = (over = {}) => ({ name: 'Minigit.exe', digest: `sha256:${sha}`, browser_download_url: 'https://x.example/Minigit.exe', ...over });
const cases: [string, unknown, boolean][] = [
  ['JSON roto', '{"tag_name":', false],
  ['sin tag', {}, false],
  ['tag enorme', { tag_name: 'v' + '9'.repeat(400), assets: [asset()] }, true],
  ['descarga por http', { tag_name: 'v9.0.0', assets: [asset({ browser_download_url: 'http://x.example/Minigit.exe' })] }, false],
  ['descarga a un archivo local', { tag_name: 'v9.0.0', assets: [asset({ browser_download_url: 'file:///C:/Windows/System32/calc.exe' })] }, false],
  ['huella mal formada', { tag_name: 'v9.0.0', assets: [asset({ digest: 'sha256:xyz' })] }, false],
  ['otro archivo', { tag_name: 'v9.0.0', assets: [asset({ name: 'otro.exe' })] }, false],
  ['assets no es una lista', { tag_name: 'v9.0.0', assets: 'Minigit.exe' }, false],
];
for (const [what, latest, canInstall] of cases) {
  const s = await make(fake(latest)).check();
  if (s.canInstall !== canInstall) problems.push(`actualización "${what}": se puede instalar = ${s.canInstall}`);
}
// Alterada, cortada a la mitad o con error: no se instala y no queda nada a medias.
for (const [what, body] of [
  ['alterada', Buffer.from('MZ malo')],
  ['cortada', () => new Response(new ReadableStream({ start: (c) => { c.enqueue(new Uint8Array([77, 90])); c.error(new Error('conexión cortada')); } }), { status: 200 })],
  ['error 500', () => new Response('x', { status: 500 })],
] as [string, Buffer | (() => Response)][]) {
  const u = make(fake({ tag_name: 'v9.0.0', assets: [asset()] }, body));
  await u.check();
  const result = await u.install().then(() => 'instalada', (e: Error) => e.message);
  if (result === 'instalada') problems.push(`actualización ${what}: se instaló`);
  if (u.status().installing) problems.push(`actualización ${what}: se quedó "instalando"`);
}
if (installed.length) problems.push(`se lanzó el instalador ${installed.length} veces con descargas malas`);
if (existsSync(path.join(tmp, 'act')) && readdirSync(path.join(tmp, 'act')).length) problems.push(`quedan descargas a medias: ${readdirSync(path.join(tmp, 'act')).join(', ')}`);
if (isNewer('v0.2.1', '0.2.1') || !isNewer('v0.10.0', '0.9.0')) problems.push('comparación de versiones');

// Invariantes.
const health = await fetch(`${base}/healthz`).then((r) => r.status, () => 0);
if (health !== 200) problems.push(`el servidor no responde: ${health}`);
const fiveHundreds = statuses.filter((s) => s >= 500).length;
if (fiveHundreds) problems.push(`${fiveHundreds} respuestas 5xx`);
const errors = internal.filter((l) => /internal_error|Error inesperado/.test(l));
if (errors.length) problems.push(`errores internos en el registro: ${errors.slice(0, 3).join(' | ')}`);

console.log(`${statuses.length} peticiones; ${problems.length} problemas`);
for (const p of problems) console.log(`  - ${p}`);
console.log(problems.length ? 'FALLO' : 'OK');
server.closeAllConnections?.();
await new Promise((r) => server.close(r));
close();
await rm(tmp, { recursive: true, force: true }).catch(() => undefined);
process.exit(0);
