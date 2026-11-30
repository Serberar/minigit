// Comprobación de la interfaz con un navegador de verdad (Chrome o Edge sin ventana, por su protocolo de
// depuración). Arranca un Minigit con datos de ejemplo, recorre las páginas en tema claro, oscuro y en móvil,
// guarda capturas y falla si la página tiene algún error de JavaScript o una petición falla.
//   node scripts/ui-check.ts [carpeta de capturas]
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const root = new URL('../', import.meta.url).href;
const { createMinigit } = await import(root + 'src/bootstrap.ts');
const { loadConfig } = await import(root + 'src/infrastructure/config/config.ts');
const { loadSecrets } = await import(root + 'src/infrastructure/config/secrets.ts');
const { createLogger } = await import(root + 'src/infrastructure/config/logger.ts');
const { runGit } = await import(root + 'src/infrastructure/out/git/run-git.ts');
const { LocalConnector } = await import(root + 'test/support/local-connector.ts');

const outDir = path.resolve(process.argv[2] ?? path.join(tmpdir(), 'minigit-ui'));
mkdirSync(outDir, { recursive: true });
const BROWSERS = [
  process.env['MINIGIT_BROWSER'],
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
].filter((b): b is string => Boolean(b));
const browserPath = BROWSERS.find((b) => existsSync(b));
if (!browserPath) {
  console.log('No hay Chrome, Edge ni Chromium: se salta la comprobación de la interfaz.');
  process.exit(0);
}

/* ---------- Minigit con datos de ejemplo ---------- */

const tmp = await mkdtemp(path.join(tmpdir(), 'minigit-ui-'));
await writeFile(path.join(tmp, 'gitconfig'), '[user]\n\tname = Ana\n\temail = ana@example.invalid\n');
Object.assign(process.env, { GIT_CONFIG_GLOBAL: path.join(tmp, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1' });
const config = loadConfig({ MINIGIT_PORT: '4990', MINIGIT_DATA_DIR: 'data' }, tmp);
const secrets = await loadSecrets(config);
const minigit = createMinigit({
  config,
  secrets,
  gitProtocols: ['file'],
  logger: createLogger({ format: 'text', level: 'error', write: () => undefined }),
  connectors: [new LocalConnector('github', 'GitHub'), new LocalConnector('gitlab', 'GitLab'), new LocalConnector('forgejo', 'Forgejo')],
});
await new Promise<void>((r) => minigit.server.listen(4990, '127.0.0.1', r));
const base = 'http://127.0.0.1:4990';
const git = (cwd: string, ...a: string[]) => runGit(a, { cwd });
const bare = async (n: string) => {
  const p = path.join(tmp, 'r', `${n}.git`);
  await git(tmp, 'init', '-q', '--bare', '--initial-branch=main', p);
  return p;
};
const app = minigit.app;
for (const name of ['web-principal', 'documentacion', 'herramientas']) {
  await app.registerMirror.execute({
    name,
    targets: [
      { platform: 'github', remote: await bare(`${name}-gh`) },
      { platform: 'gitlab', remote: await bare(`${name}-gl`) },
    ],
  });
}
// Un espejo con commits en dos ramas, sincronizado.
const work = path.join(tmp, 'trabajo');
await git(tmp, 'init', '-q', '--initial-branch=main', work);
for (const f of ['README.md', 'src/app.ts']) {
  mkdirSync(path.dirname(path.join(work, f)), { recursive: true });
  await writeFile(path.join(work, f), `# ${f}\n\nContenido de ejemplo.\n`);
  await git(work, 'add', '.');
  await git(work, 'commit', '-q', '-m', `Añade ${f}`);
}
await writeFile(
  path.join(work, 'README.md'),
  [
    '# Web principal',
    '',
    'Proyecto de **ejemplo** con `código en línea` y un [enlace a la guía](docs/guia.md).',
    '',
    '## Cómo empezar',
    '',
    '1. Clona el repositorio',
    '2. Instala las dependencias',
    '- [x] Tarea hecha',
    '- [ ] Tarea pendiente',
    '',
    '> Una cita importante.',
    '',
    '```js',
    'console.log("<script>alert(1)</script>");',
    '```',
    '',
    '<script>alert("esto no se ejecuta")</script>',
  ].join('\n'),
);
mkdirSync(path.join(work, 'docs'), { recursive: true });
await writeFile(path.join(work, 'docs', 'guia.md'), '# Guía\n\nTexto de la guía.\n');
await writeFile(path.join(work, 'src', 'app.ts'), 'export function saluda(nombre: string) {\n  return `Hola, ${nombre}`;\n}\n');
await git(work, 'add', '.');
await git(work, 'commit', '-q', '-m', 'Mejora el README y añade la guía');
await git(work, 'tag', '-a', 'v1.0', '-m', 'Primera versión');
await git(work, 'checkout', '-q', '-b', 'tema/nuevo-diseno');
await writeFile(path.join(work, 'estilo.css'), 'body { color: red }\n');
await git(work, 'add', '.');
await git(work, 'commit', '-q', '-m', 'Prueba un estilo nuevo');
const repo = path.join(tmp, 'data', 'repos', 'web-principal.git');
await git(work, 'push', '-q', repo, 'main', 'tema/nuevo-diseno', 'v1.0');
for (const b of ['main', 'tema/nuevo-diseno']) {
  const sha = (await git(repo, 'rev-parse', `refs/heads/${b}`)).stdout.trim();
  await app.pushChange.execute({ mirror: 'web-principal', branch: b, commit: sha });
}

// Otro espejo con una rama pendiente: una de sus plataformas ya no existe.
const repo2 = path.join(tmp, 'data', 'repos', 'documentacion.git');
// Se borra antes del push: el hook de Minigit replica en cuanto llega.
await rm(path.join(tmp, 'r', 'documentacion-gl.git'), { recursive: true, force: true });
await git(work, 'push', '-q', repo2, 'main');
await new Promise((r) => setTimeout(r, 1500));
await app.pushChange.execute({ mirror: 'documentacion', branch: 'main', commit: (await git(repo2, 'rev-parse', 'refs/heads/main')).stdout.trim() });

/* ---------- Navegador ---------- */

const profile = path.join(tmp, 'perfil');
const browser = spawn(
  browserPath,
  ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--window-size=1280,900', 'about:blank'],
  { stdio: 'ignore' },
);
let port = '';
for (let i = 0; i < 100 && !port; i++) {
  await new Promise((r) => setTimeout(r, 100));
  const file = path.join(profile, 'DevToolsActivePort');
  if (existsSync(file)) port = readFileSync(file, 'utf8').split('\n')[0]!.trim();
}
if (!port) throw new Error('el navegador no arrancó');
const targets = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()) as { type: string; webSocketDebuggerUrl: string }[];
const ws = new WebSocket(targets.find((t) => t.type === 'page')!.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener('open', r, { once: true }));

let nextId = 0;
const waiting = new Map<number, (v: any) => void>();
const problems: string[] = [];
ws.addEventListener('message', (event) => {
  const msg = JSON.parse(String(event.data));
  if (msg.id && waiting.has(msg.id)) {
    waiting.get(msg.id)!(msg.error ? Promise.reject(new Error(msg.error.message)) : msg.result);
    waiting.delete(msg.id);
  }
  if (msg.method === 'Runtime.exceptionThrown') problems.push(`excepción: ${msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text}`);
  if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') problems.push(`console.error: ${msg.params.args.map((a: any) => a.value ?? a.description).join(' ')}`);
  if (msg.method === 'Log.entryAdded' && msg.params.entry.level === 'error') problems.push(`navegador: ${msg.params.entry.text} ${msg.params.entry.url ?? ''}`);
  if (msg.method === 'Network.responseReceived' && msg.params.response.status >= 400 && !msg.params.response.url.endsWith('/api/session')) {
    problems.push(`HTTP ${msg.params.response.status}: ${msg.params.response.url}`);
  }
});
const send = (method: string, params: Record<string, unknown> = {}) =>
  new Promise<any>((resolve) => {
    const id = ++nextId;
    waiting.set(id, resolve);
    ws.send(JSON.stringify({ id, method, params }));
  });
const evaluate = async (expression: string) => (await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })).result?.value;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const settle = async () => {
  for (let i = 0; i < 50; i++) {
    await sleep(100);
    if (await evaluate(`document.readyState === 'complete' && !document.querySelector('#view .loading')`)) break;
  }
  await sleep(250);
};
const shot = async (name: string) => {
  const { data } = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  await writeFile(path.join(outDir, `${name}.png`), Buffer.from(data, 'base64'));
};
const open = async (hash: string) => {
  await evaluate(`location.hash = ${JSON.stringify(hash)}`);
  await settle();
};

await send('Page.enable');
await send('Runtime.enable');
await send('Log.enable');
await send('Network.enable');
await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });
await send('Page.navigate', { url: base + '/' });
await settle();
await shot('00-entrar');
const login = await evaluate(`fetch('/api/session', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: ${JSON.stringify(secrets.apiToken)} }) }).then(async (r) => r.status + ' ' + (await r.text()))`);
if (!/^20[04]/.test(String(login))) throw new Error(`no se pudo entrar: ${login}`);
await evaluate(`location.hash = '#/espejos'`);
await send('Page.reload');
await settle();

const pages: [string, string][] = [
  ['00-panel', '#/'],
  ['01-espejos', '#/espejos'],
  ['02-espejo-ramas', '#/espejos/web-principal'],
  ['03-espejo-configuracion', '#/espejos/web-principal/configuracion'],
  ['04-espejo-vacio', '#/espejos/herramientas'],
  ['04b-espejo-pendiente', '#/espejos/documentacion'],
  ['05-ajustes', '#/ajustes'],
  ['30-codigo', '#/espejos/web-principal/codigo'],
  ['31-archivo', '#/espejos/web-principal/codigo?ref=main&path=src/app.ts&archivo=1'],
  ['32-commits', '#/espejos/web-principal/commits'],
  ['34-etiquetas', '#/espejos/web-principal/etiquetas'],
  ['35-codigo-otra-rama', '#/espejos/web-principal/codigo?ref=tema/nuevo-diseno'],
];
for (const [name, hash] of pages) {
  await open(hash);
  await shot(name);
}
// El README: el enlace relativo lleva al archivo, y su HTML se muestra como texto.
await open('#/espejos/web-principal/codigo');
const guide = await evaluate(`document.querySelector('.markdown a[href*="guia"]')?.getAttribute('href')`);
if (guide !== '#/espejos/web-principal/codigo?ref=main&path=docs%2Fguia.md&archivo=1') problems.push(`enlace relativo del README: ${guide}`);
if (await evaluate(`document.querySelectorAll('.markdown script').length`)) problems.push('el README ha metido un <script> en la página');
if (!(await evaluate(`document.querySelector('.markdown').textContent.includes('<script>alert("esto no se ejecuta")</script>')`))) {
  problems.push('el HTML del README no se muestra como texto');
}
// Detalle del primer commit de la lista.
await open('#/espejos/web-principal/commits');
const firstCommit = await evaluate(`document.querySelector('.commit-list a.commit-subject')?.getAttribute('href')`);
if (!firstCommit) problems.push('la lista de commits está vacía');
else {
  await open(firstCommit);
  await shot('33-commit');
  if (!(await evaluate(`document.querySelectorAll('.diff-file').length > 0`))) problems.push('el detalle del commit no muestra archivos');
}
// Ventana de nuevo espejo con el atajo "n".
await open('#/espejos');
await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'n', text: 'n' });
await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'n' });
await sleep(600);
await shot('06-nuevo-espejo');
if (!(await evaluate(`document.querySelector('#modal').open`))) problems.push('el atajo "n" no abrió la ventana de nuevo espejo');
await evaluate(`document.querySelector('#modal').close()`);
// Búsqueda y filtros.
await evaluate(`(() => { const i = document.querySelector('#mirror-search'); i.value = 'docu'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
await sleep(200);
const shown = await evaluate(`document.querySelectorAll('#mirror-list .card').length`);
if (shown !== 1) problems.push(`la búsqueda "docu" muestra ${shown} espejos, no 1`);

// Tema oscuro y móvil.
await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
for (const [name, hash] of [['10-oscuro-espejos', '#/espejos'], ['11-oscuro-espejo', '#/espejos/web-principal']] as const) {
  await open(hash);
  await shot(name);
}
await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
for (const [name, hash] of [['20-movil-espejos', '#/espejos'], ['21-movil-espejo', '#/espejos/web-principal']] as const) {
  await open(hash);
  await shot(name);
}
await evaluate(`document.querySelector('#menu-toggle').click()`);
await sleep(400);
await shot('22-movil-menu');
const menu = await evaluate(`(() => { const r = document.querySelector('#sidebar').getBoundingClientRect(); const cs = getComputedStyle(document.querySelector('#sidebar')); return { top: r.top, bottom: r.bottom, h: innerHeight, pos: cs.position, height: cs.height }; })()`);
if (menu.bottom < menu.h - 2) problems.push(`el menú del móvil no llega abajo: ${JSON.stringify(menu)}`);

ws.close();
browser.kill();
minigit.server.close();
minigit.close();
await sleep(300);
await rm(tmp, { recursive: true, force: true, maxRetries: 5 }).catch(() => undefined);

console.log(`Capturas en ${outDir}`);
for (const p of problems) console.log(`  ${p}`);
console.log(problems.length === 0 ? 'OK' : 'FALLO');
process.exit(problems.length === 0 ? 0 : 1);
