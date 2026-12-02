// Comprobación de la interfaz con un navegador de verdad (Chrome o Edge sin ventana, por su protocolo de
// depuración). Arranca un Minigit con datos de ejemplo, recorre las páginas en tema claro, oscuro y en móvil,
// guarda capturas y falla si la página tiene algún error de JavaScript o una petición falla.
//   node scripts/ui-check.ts [carpeta de capturas]
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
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
const config = loadConfig({ MINIGIT_PORT: '4990', MINIGIT_DATA_DIR: 'data', MINIGIT_LOCAL_ROOTS: 'equipo' }, tmp);
const secrets = await loadSecrets(config);
// Conectores de prueba con una API simulada: sus repositorios son carpetas locales y crearlos crea una de verdad.
const repoDir = (platform: string, owner: string, name: string) => path.join(tmp, 'r', platform, owner, `${name}.git`);
const settingsStore = new Map<string, any>();
const people = new Map<string, Set<string>>();
const issueStore = new Map<string, any[]>();
// Permisos de cada token de prueba: al de GitLab le falta uno que hace falta para todo; el de GitHub se cambia en la prueba de borrar.
const tokenScopes: Record<string, any> = {
  gitlab: { missing: [{ name: 'write_repository', why: 'Sin él no puede subir tu código a GitLab.', feature: null }], howToFix: 'Crea uno nuevo en GitLab y ponlo en Cuentas, Cambiar token.' },
};
const apiFor = (platform: string) => ({
  account: async () => ({ login: 'ana', name: 'Ana García' }),
  tokenPermissions: async () => tokenScopes[platform] ?? null,
  issues: async (_remote: string, state: string) => (issueStore.get(platform) ?? []).filter((i) => i.state === state),
  createIssue: async (_remote: string, issue: { title: string }) => {
    const list = issueStore.get(platform) ?? [];
    const created = { number: list.length + 1, title: issue.title, author: 'ana', state: 'open', comments: 0, labels: ['ayuda'], createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), webUrl: '' };
    issueStore.set(platform, [...list, created]);
    return created;
  },
  setIssueState: async (_remote: string, number: number, state: string) => {
    issueStore.set(platform, (issueStore.get(platform) ?? []).map((i) => (i.number === number ? { ...i, state } : i)));
  },
  pullRequests: async (_remote: string, state: string) =>
    state === 'open'
      ? [{ number: 7, title: 'Nuevo diseño', author: 'luis', state: 'open', draft: true, source: 'tema/nuevo-diseno', target: 'main', createdAt: new Date().toISOString(), webUrl: '' }]
      : [{ number: 3, title: 'Arregla el menú', author: 'ana', state: 'merged', draft: false, source: 'fix/menu', target: 'main', createdAt: new Date(Date.now() - 864e5).toISOString(), webUrl: '' }],
  collaborators: async () => ({
    members: [...(people.get(platform) ?? [])].map((login) => ({ login, name: login, permission: 'write' as const })),
    invitations: platform === 'github' ? [{ id: '1', login: 'pendiente', permission: 'read' as const }] : [],
  }),
  addCollaborator: async (_remote: string, login: string) => {
    people.set(platform, new Set([...(people.get(platform) ?? []), login]));
    return platform === 'github' ? ('invited' as const) : ('added' as const);
  },
  removeCollaborator: async (_remote: string, login: string) => void people.get(platform)?.delete(login),
  cancelInvitation: async () => undefined,
  // Lo mismo que dice el listado (privado y archivado), si no se ha cambiado antes.
  repositorySettings: async (remote: string) => {
    if (settingsStore.has(remote)) return settingsStore.get(remote);
    const listed = (await apiFor(platform).listRepositories()).find((r: { remote: string }) => r.remote === remote);
    return { name: path.basename(remote, '.git'), fullName: `ana/${path.basename(remote, '.git')}`, private: listed?.private ?? true, description: 'Proyecto de ejemplo', archived: listed?.archived ?? false, defaultBranch: 'main', webUrl: `https://${platform}.example/ana/${path.basename(remote, '.git')}`, remote };
  },
  updateRepository: async (remote: string, patch: Record<string, unknown>) => {
    const next = { ...(await apiFor(platform).repositorySettings(remote)), ...patch };
    settingsStore.set(remote, next);
    return next;
  },
  deleteRepository: async (remote: string) => {
    if (!existsSync(remote)) return 'missing' as const;
    await rm(remote, { recursive: true, force: true });
    settingsStore.delete(remote);
    return 'deleted' as const;
  },
  listRepositories: async () => {
    const dir = path.join(tmp, 'r', platform, 'ana');
    const { readdirSync } = await import('node:fs');
    return (existsSync(dir) ? readdirSync(dir) : [])
      .filter((n) => n.endsWith('.git'))
      .map((n, i) => ({
        fullName: `ana/${n.slice(0, -4)}`,
        name: n.slice(0, -4),
        owner: 'ana',
        private: i % 2 === 0,
        description: i === 0 ? 'Un repositorio que ya existía' : '',
        remote: path.join(dir, n),
        webUrl: `https://${platform}.example/ana/${n.slice(0, -4)}`,
        updatedAt: new Date(Date.now() - i * 86_400_000).toISOString(),
        defaultBranch: 'main',
        // Los que empiezan por "viejo" están archivados en la plataforma.
        archived: n.startsWith('viejo'),
      }))
      .concat(
        // Repositorios de otros (organizaciones, otras personas) a los que "ana" tiene acceso.
        (existsSync(path.join(tmp, 'r', platform)) ? readdirSync(path.join(tmp, 'r', platform)) : [])
          .filter((owner) => owner !== 'ana' && !owner.endsWith('.git'))
          .flatMap((owner) =>
            readdirSync(path.join(tmp, 'r', platform, owner))
              .filter((n) => n.endsWith('.git'))
              .map((n) => ({
                fullName: `${owner}/${n.slice(0, -4)}`,
                name: n.slice(0, -4),
                owner,
                private: true,
                description: '',
                remote: path.join(tmp, 'r', platform, owner, n),
                webUrl: '',
                updatedAt: new Date(Date.now() - 400 * 86_400_000).toISOString(),
                defaultBranch: 'main',
                archived: false,
              })),
          ),
      );
  },
  createRepository: async (r: { owner: string | null; name: string }) => {
    const p = repoDir(platform, r.owner ?? 'ana', r.name);
    const created = !existsSync(p);
    if (created) await runGit(['init', '-q', '--bare', '--initial-branch=main', p]);
    return { remote: p, created };
  },
  ensureWebhook: async () => 'created' as const,
  removeWebhook: async () => 'absent' as const,
});
class ApiConnector extends LocalConnector {
  override readonly api;
  constructor(id: string, label: string) {
    super(id, label);
    this.api = apiFor(id) as never;
  }
}
const minigit = createMinigit({
  config,
  secrets,
  gitProtocols: ['file'],
  logger: createLogger({ format: 'text', level: 'error', write: () => undefined }),
  connectors: [new ApiConnector('github', 'GitHub'), new ApiConnector('gitlab', 'GitLab'), new LocalConnector('forgejo', 'Forgejo')],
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

// Repositorios que ya existen en la cuenta de GitHub de prueba (uno con commits).
for (const name of ['proyecto-antiguo', 'notas', 'blog', 'utilidades']) await git(tmp, 'init', '-q', '--bare', '--initial-branch=main', repoDir('github', 'ana', name));
for (const name of ['proyecto-antiguo', 'blog', 'utilidades']) await git(work, 'push', '-q', repoDir('github', 'ana', name), 'main');
// Proyectos en "este equipo": un clon que hace push a Minigit y otro que va directo a una plataforma.
await git(tmp, 'clone', '-q', repo, path.join(tmp, 'equipo', 'web-principal'));
await git(tmp, 'clone', '-q', repoDir('github', 'ana', 'proyecto-antiguo'), path.join(tmp, 'equipo', 'trabajo', 'proyecto-antiguo'));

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
// Respuestas de error que la prueba provoca a propósito (una vez cada una): ni la respuesta ni su aviso en la consola cuentan.
const expectedErrors: string[] = [];
const expected = (url: string | undefined) => {
  const i = url ? expectedErrors.indexOf(url) : -1;
  return i >= 0;
};
ws.addEventListener('message', (event) => {
  const msg = JSON.parse(String(event.data));
  if (msg.id && waiting.has(msg.id)) {
    waiting.get(msg.id)!(msg.error ? Promise.reject(new Error(msg.error.message)) : msg.result);
    waiting.delete(msg.id);
  }
  if (msg.method === 'Runtime.exceptionThrown') problems.push(`excepción: ${msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text}`);
  if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') problems.push(`console.error: ${msg.params.args.map((a: any) => a.value ?? a.description).join(' ')}`);
  if (msg.method === 'Log.entryAdded' && msg.params.entry.level === 'error' && expected(msg.params.entry.url)) {
    expectedErrors.splice(expectedErrors.indexOf(msg.params.entry.url), 1);
    return;
  }
  if (msg.method === 'Log.entryAdded' && msg.params.entry.level === 'error') problems.push(`navegador: ${msg.params.entry.text} ${msg.params.entry.url ?? ''}`);
  if (msg.method === 'Network.responseReceived' && msg.params.response.status >= 400 && !msg.params.response.url.endsWith('/api/session') && !expected(msg.params.response.url)) {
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
  for (let i = 0; i < 100; i++) {
    await sleep(100);
    if (await evaluate(`document.readyState === 'complete' && !document.querySelector('#view .loading')`)) break;
  }
  await sleep(250);
};
const shot = async (name: string) => {
  const { data } = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  await writeFile(path.join(outDir, `${name}.png`), Buffer.from(data, 'base64'));
};
// Inicio: marca la fila que contiene ese texto y pulsa una acción de la barra de arriba.
const pickRow = (text: string) => evaluate(`(() => { const li = [...document.querySelectorAll('.project-list > li')].find((l) => l.textContent.includes(${JSON.stringify(text)})); if (!li) return false; const b = li.querySelector('[data-key]'); if (!b.checked) b.click(); return true; })()`);
const bulk = (id: string) => evaluate(`(() => { const b = document.querySelector('[data-bulk="${id}"]'); if (!b || b.disabled) return false; b.click(); return true; })()`);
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
  ['00-inicio', '#/'],
  ['02-espejo-ramas', '#/espejos/web-principal'],
  ['03-espejo-configuracion', '#/espejos/web-principal/configuracion'],
  ['04-espejo-vacio', '#/espejos/herramientas'],
  ['04b-espejo-pendiente', '#/espejos/documentacion'],
  ['05-ajustes', '#/ajustes'],
  ['06-cuentas', '#/cuentas'],
  ['06b-actividad', '#/actividad'],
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
// Carrera al navegar: Inicio tarda en cargar (su petición se retiene 1,5 s) y mientras tanto se va a Cuentas.
// El Panel no debe pintarse encima de Cuentas al terminar, ni dejar su refresco automático en marcha.
{
  await evaluate(`(() => {
    window.__intervals = new Set();
    const set = window.setInterval.bind(window), clear = window.clearInterval.bind(window);
    window.__restore = () => { window.setInterval = set; window.clearInterval = clear; };
    window.setInterval = (...a) => { const id = set(...a); window.__intervals.add(id); return id; };
    window.clearInterval = (id) => { window.__intervals.delete(id); return clear(id); };
  })()`);
  await open('#/ajustes');
  await send('Fetch.enable', { patterns: [{ urlPattern: '*/api/projects*' }] });
  const held = new Promise<string>((resolve) => {
    const onMessage = (event: MessageEvent) => {
      const msg = JSON.parse(String(event.data));
      if (msg.method !== 'Fetch.requestPaused') return;
      ws.removeEventListener('message', onMessage);
      resolve(msg.params.requestId);
    };
    ws.addEventListener('message', onMessage);
  });
  await evaluate(`location.hash = '#/'`);
  const requestId = await held;
  await evaluate(`location.hash = '#/cuentas'`);
  await sleep(1500);
  await send('Fetch.continueRequest', { requestId });
  await send('Fetch.disable');
  await sleep(1500);
  const title = await evaluate(`document.querySelector('#view h2')?.textContent`);
  if (title !== 'Cuentas') problems.push(`carrera al navegar: Inicio se pintó encima de Cuentas ("${title}")`);
  const active = await evaluate(`window.__intervals.size`);
  if (active !== 0) problems.push(`carrera al navegar: quedan ${active} refrescos automáticos en marcha`);
  // Se deja todo como estaba sin recargar (una recarga a medias se comería la siguiente navegación).
  await evaluate(`window.__restore()`);
}
// El README: el enlace relativo lleva al archivo, y su HTML se muestra como texto.
await open('#/espejos/web-principal/codigo');
const guide = await evaluate(`document.querySelector('.markdown a[href*="guia"]')?.getAttribute('href')`);
if (guide !== '#/espejos/web-principal/codigo?ref=main&path=docs%2Fguia.md&archivo=1') problems.push(`enlace relativo del README: ${guide} (en ${await evaluate('location.hash')}: ${await evaluate("document.querySelector('#view').textContent.replace(/\\s+/g, ' ').slice(0, 300)")})`);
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
// Cuentas: solo las conectadas, y "Ver sus proyectos" lleva a su pestaña de Inicio.
await open('#/cuentas');
await shot('07-cuentas');
const cards = await evaluate(`[...document.querySelectorAll('.card.account h3')].map((h) => h.textContent.replace(/\\s+/g, ' ').trim())`);
if (JSON.stringify(cards) !== JSON.stringify(['GitHub Conectada', 'GitLab Faltan permisos', 'Forgejo Solo git'])) problems.push(`cuentas: ${JSON.stringify(cards)}`);
if (!(await evaluate(`[...document.querySelectorAll('.card.account')].find((c) => c.textContent.includes('GitLab'))?.querySelector('.perm-note')?.textContent.includes('le falta el permiso write_repository')`))) problems.push('cuentas: no dice qué permiso le falta al token de GitLab');
await evaluate(`document.querySelector('.card.account a[href^="#/?pestana=github"]').click()`);
await settle();
if ((await evaluate(`document.querySelector('.tabs .tab.active')?.dataset.tab`)) !== 'github') problems.push('cuentas: "Ver sus proyectos" no abre la pestaña de GitHub en Inicio');
if (!(await evaluate(`document.querySelector('#view .perm-note')?.textContent.includes('A tu token de GitLab le falta el permiso write_repository')`))) problems.push('inicio: no avisa del permiso que le falta al token de GitLab');
// Pasar a Minigit uno solo desde su pestaña de Inicio.
const adoptButton = await evaluate(`[...document.querySelectorAll('.project-list > li')].findIndex((li) => li.textContent.includes('proyecto-antiguo'))`);
if (adoptButton < 0) problems.push('inicio: la pestaña de GitHub no muestra proyecto-antiguo');
else {
  await pickRow('proyecto-antiguo');
  if (!(await bulk('adopt'))) problems.push('inicio: "Pasar a Minigit" no está disponible para el marcado');
  for (let i = 0; i < 20 && !(await evaluate(`!!document.querySelector('#modal[open] form')`)); i++) await sleep(100);
  await shot('08-convertir-en-espejo');
  await evaluate(`document.querySelector('#modal form').requestSubmit()`);
  for (let i = 0; i < 100 && (await git(repoDir('gitlab', 'ana', 'proyecto-antiguo'), 'rev-parse', '--verify', '-q', 'refs/heads/main').catch(() => ({ code: 1 }))).code !== 0; i++) await sleep(200);
  for (let i = 0; i < 100 && !(await evaluate(`/Conversión terminada/.test(document.querySelector('#batch h3')?.textContent ?? '')`)); i++) await sleep(200);
  await open('#/espejos/proyecto-antiguo');
  await shot('09-espejo-convertido');
  const status = await evaluate(`document.querySelector('.repo-head .badge')?.textContent`);
  if (status !== 'Sincronizado') problems.push(`el espejo convertido no está sincronizado: ${status}`);
  const copied = existsSync(repoDir('gitlab', 'ana', 'proyecto-antiguo')) && (await git(repoDir('gitlab', 'ana', 'proyecto-antiguo'), 'rev-parse', '--verify', '-q', 'refs/heads/main')).code === 0;
  if (!copied) problems.push('la rama main no llegó al repositorio creado en GitLab');
}
// Convertir varios a la vez desde Inicio: marcar todos los que aún no son espejo y pasarlos a GitLab en segundo plano.
await open('#/?pestana=github');
const pickable = await evaluate(`document.querySelectorAll('.project-list [data-key]').length`);
if (pickable !== 3) problems.push(`convertir varios: se esperaban 3 repositorios por convertir y hay ${pickable}`);
await evaluate(`document.querySelector('#pick-all').click()`);
if ((await evaluate(`document.querySelector('#pick-count').textContent`)) !== '3 marcados') problems.push(`convertir varios: la barra dice ${await evaluate(`document.querySelector('#pick-count').textContent`)}`);
await shot('09a-barra-de-acciones');
await bulk('adopt');
for (let i = 0; i < 20 && !(await evaluate(`!!document.querySelector('#modal[open] form')`)); i++) await sleep(100);
await shot('09b-convertir-varios');
if (await evaluate(`!!document.querySelector('#modal [name^="owner:"]') || document.querySelector('#modal').textContent.includes('Forgejo')`)) problems.push('convertir varios: la ventana pide cuenta u organización o enseña servicios sin conectar');
await evaluate(`document.querySelector('#modal form').requestSubmit()`);
for (let i = 0; i < 150 && !(await evaluate(`/Conversión terminada/.test(document.querySelector('#batch h3')?.textContent ?? '') && document.querySelectorAll('#batch .people-list li').length === 3`)); i++) await sleep(200);
await settle();
await shot('09c-conversion-terminada');
const batchStates = await evaluate(`[...document.querySelectorAll('#batch .people-list li')].map((li) => li.querySelector('.badge').textContent)`);
if (JSON.stringify(batchStates) !== JSON.stringify(['Hecho', 'Hecho', 'Hecho'])) problems.push(`convertir varios: ${JSON.stringify(batchStates)}`);
for (const name of ['blog', 'utilidades']) {
  const ok = existsSync(repoDir('gitlab', 'ana', name)) && (await git(repoDir('gitlab', 'ana', name), 'rev-parse', '--verify', '-q', 'refs/heads/main')).code === 0;
  if (!ok) problems.push(`convertir varios: la rama main de ${name} no llegó a GitLab`);
}
if ((await evaluate(`document.querySelectorAll('.project-list [data-key]').length`)) !== 0) problems.push('convertir varios: al terminar, la lista sigue ofreciendo convertir');
await evaluate(`document.querySelector('[data-act="batch-dismiss"]')?.click()`);
// Ajustes del repositorio en las plataformas del espejo convertido (las dos con API simulada).
await open('#/espejos/proyecto-antiguo/configuracion');
await shot('36-ajustes-repositorio');
if ((await evaluate(`document.querySelectorAll('#repo-settings .data-table tbody tr').length`)) !== 2) problems.push('los ajustes del repositorio no muestran las dos plataformas');
// Personas: invitar a la misma persona en las dos plataformas (el usuario se copia solo en la segunda).
await open('#/espejos/proyecto-antiguo/personas');
await evaluate(`(() => { const i = document.querySelector('#invite-form [data-first]'); i.value = 'luis'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
await evaluate(`document.querySelector('#invite-form').requestSubmit()`);
for (let i = 0; i < 30 && !(await evaluate(`document.body.textContent.includes('luis') && !document.querySelector('#invite-form [data-first]')?.value`)); i++) await sleep(200);
await settle();
await shot('37-personas');
const invited = await evaluate(`[...document.querySelectorAll('.people-list strong')].filter((s) => s.textContent === 'luis').length`);
if (invited !== 2) problems.push(`la invitación no aparece en las dos plataformas (${invited})`);
// Issues: crear una en GitLab, verla en su sección y cerrarla.
await open('#/espejos/proyecto-antiguo/issues');
await evaluate(`document.querySelector('[data-new-issue]').click()`);
await sleep(300);
await evaluate(`(() => { const f = document.querySelector('#modal form'); f.platform.value = 'gitlab'; f.title.value = 'El menú no se abre en el móvil'; f.body.value = 'Pasos para reproducirlo'; f.requestSubmit(); })()`);
for (let i = 0; i < 30 && !(await evaluate(`document.body.textContent.includes('El menú no se abre')`)); i++) await sleep(200);
await settle();
await shot('38-issues');
const inGitlab = await evaluate(`[...document.querySelectorAll('.issue-platform')].find((s) => s.textContent.includes('GitLab'))?.textContent.includes('El menú no se abre')`);
if (!inGitlab) problems.push('la issue creada no aparece en la sección de GitLab');
await evaluate(`document.querySelector('[data-issue-state="closed"]').click()`);
for (let i = 0; i < 30 && (await evaluate(`document.body.textContent.includes('El menú no se abre')`)); i++) await sleep(200);
if (await evaluate(`document.body.textContent.includes('El menú no se abre')`)) problems.push('cerrar la issue no la quita de las abiertas');
// Compartir: la dirección de cada plataforma, lista para copiar.
await evaluate(`document.querySelector('[data-action="share"]').click()`);
for (let i = 0; i < 30 && !(await evaluate(`!!document.querySelector('#modal[open] .share-list')`)); i++) await sleep(100);
await settle();
await shot('39b-compartir');
const shared = await evaluate(`[...document.querySelectorAll('#modal .share-list a[target="_blank"]')].map((a) => a.href)`);
if (!shared.includes('https://github.example/ana/proyecto-antiguo')) problems.push(`compartir no muestra la página de cada plataforma: ${JSON.stringify(shared)}`);
if (!(await evaluate(`!!document.querySelector('#modal [data-copy^="GitHub: "]')`))) problems.push('falta "Copiar todos los enlaces"');
await evaluate(`document.querySelector('#modal').close()`);
await open('#/espejos/proyecto-antiguo/pull-requests');
await shot('39-pull-requests');
if (!(await evaluate(`document.body.textContent.includes('Nuevo diseño') && document.body.textContent.includes('Borrador')`))) problems.push('las pull requests no se muestran');
// Este equipo: buscar proyectos y verlos agrupados.
await open('#/equipo');
if (await evaluate(`document.querySelector('#sidebar a[data-section="equipo"]').hidden`)) problems.push('el menú no muestra "Este equipo" en local');
// Inicio ya pudo empezar una búsqueda: se espera a que acabe (con la puesta al día en marcha, puede tardar).
for (let i = 0; i < 150 && (await evaluate(`!!document.querySelector('#scan')?.disabled`)); i++) await sleep(200);
await evaluate(`document.querySelector('#scan').click()`);
for (let i = 0; i < 150 && !(await evaluate(`document.body.textContent.includes('proyectos encontrados ')`)); i++) await sleep(200);
await settle();
await shot('41-este-equipo');
const groups = await evaluate(`[...document.querySelectorAll('.group-title')].map((h) => h.textContent.replace(/\\s+/g, ' ').trim())`);
if (JSON.stringify(groups) !== JSON.stringify(['Con Minigit 1', 'Sin Minigit 1'])) {
  const server = await evaluate("fetch('/api/local/projects').then((r) => r.json()).then((d) => d.status + ' ' + d.projects.length)");
  const pages = await evaluate("document.querySelectorAll('#view > .page').length + ' página(s); hash ' + location.hash");
  problems.push(`grupos de este equipo: ${JSON.stringify(groups)} (servidor: ${server}; ${pages})`);
}
// Conectar a Minigit el proyecto que iba directo a la plataforma (el espejo se sugiere solo).
await evaluate(`document.querySelector('[data-connect]').click()`);
for (let i = 0; i < 20 && !(await evaluate(`!!document.querySelector('#modal[open] form')`)); i++) await sleep(100);
await shot('42-conectar');
if ((await evaluate(`document.querySelector('#modal select[name="mirror"]').value`)) !== 'proyecto-antiguo') problems.push('no se sugiere el espejo del repositorio');
await evaluate(`document.querySelector('#modal form').requestSubmit()`);
for (let i = 0; i < 30 && !(await evaluate(`[...document.querySelectorAll('.group-title')].some((h) => h.textContent.includes('Con Minigit') && h.textContent.includes('2'))`)); i++) await sleep(200);
const afterConnect = await evaluate(`[...document.querySelectorAll('.group-title')].map((h) => h.textContent.replace(/\\s+/g, ' ').trim())`);
if (JSON.stringify(afterConnect) !== JSON.stringify(['Con Minigit 2'])) problems.push(`tras conectar: ${JSON.stringify(afterConnect)}`);
const remoteNow = (await git(path.join(tmp, 'equipo', 'trabajo', 'proyecto-antiguo'), 'remote', 'get-url', 'plataforma')).code === 0;
if (!remoteNow) problems.push('el origin anterior no quedó guardado como "plataforma"');
// Clonar un espejo en este equipo desde su página.
await open('#/espejos/documentacion');
await evaluate(`document.querySelector('[data-action="clone-here"]').click()`);
for (let i = 0; i < 20 && !(await evaluate(`!!document.querySelector('#modal[open] form')`)); i++) await sleep(100);
await evaluate(`(() => { const f = document.querySelector('#modal form'); f.parent.value = ${JSON.stringify(path.join(tmp, 'equipo'))}; f.requestSubmit(); })()`);
for (let i = 0; i < 50 && !existsSync(path.join(tmp, 'equipo', 'documentacion', '.git')); i++) await sleep(200);
if (!existsSync(path.join(tmp, 'equipo', 'documentacion', '.git'))) problems.push('clonar desde la página del espejo no creó la carpeta');
// Un proyecto: cambiar un archivo en el clon, verlo, guardarlo y subirlo a Minigit (que lo replica).
const clonePath = path.join(tmp, 'equipo', 'web-principal');
await writeFile(path.join(clonePath, 'README.md'), '# Web principal\n\nCambiado desde el navegador.\n');
await writeFile(path.join(clonePath, 'notas.txt'), 'nuevo\n');
await open(`#/equipo/proyecto?ruta=${encodeURIComponent(clonePath)}`);
await shot('43-proyecto');
if (!(await evaluate(`document.querySelector('.state-line').textContent.includes('2 cambios sin guardar')`))) problems.push('proyecto: la frase de estado no dice los cambios');
await evaluate(`document.querySelector('[data-diff="README.md"]').click()`);
for (let i = 0; i < 30 && !(await evaluate(`!!document.querySelector('.file-diff tr.add')`)); i++) await sleep(100);
if (!(await evaluate(`[...document.querySelectorAll('.file-diff tr.add')].some((tr) => tr.textContent.includes('Cambiado desde el navegador'))`))) problems.push('proyecto: al abrir un archivo no se ve lo que cambió');
await shot('43b-proyecto-diferencias');
const listed = await evaluate(`[...document.querySelectorAll('input[name="pick"]')].map((i) => i.value).sort()`);
if (JSON.stringify(listed) !== JSON.stringify(['README.md', 'notas.txt'])) problems.push(`cambios del proyecto: ${JSON.stringify(listed)}`);
await evaluate(`(() => { const f = document.querySelector('#publish-form'); f.message.value = 'Cambio desde Minigit'; f.requestSubmit(); })()`);
for (let i = 0; i < 50 && !(await evaluate(`document.body.textContent.includes('Todo guardado')`)); i++) await sleep(200);
await settle();
const pushedSubject = (await git(repo, 'log', '-1', '--format=%s', 'refs/heads/main')).stdout.trim();
if (pushedSubject !== 'Cambio desde Minigit') problems.push(`el commit no llegó a Minigit (${pushedSubject})`);
if (!(await evaluate(`document.querySelector('.state-line').textContent.includes('Todo al día')`))) problems.push('proyecto: tras guardar y subir no dice que está al día');
if (!(await evaluate(`document.querySelector('.history-list li')?.textContent.includes('Cambio desde Minigit')`))) problems.push('proyecto: la historia no enseña el commit nuevo');
// Ramas: crear una, guardar en ella, juntarla en la principal y borrarla.
await evaluate(`document.querySelector('[data-act="branches"]').click()`);
for (let i = 0; i < 20 && !(await evaluate(`!!document.querySelector('#modal[open] #new-branch')`)); i++) await sleep(100);
await shot('43c-ramas');
await evaluate(`(() => { const f = document.querySelector('#new-branch'); f.name.value = 'nueva-portada'; f.requestSubmit(); })()`);
for (let i = 0; i < 30 && !(await evaluate(`document.querySelector('[data-act="branches"]')?.textContent.includes('nueva-portada')`)); i++) await sleep(200);
if (!(await evaluate(`document.querySelector('[data-act="branches"]').textContent.includes('nueva-portada')`))) problems.push('ramas: crear una rama no cambia a ella');
await writeFile(path.join(clonePath, 'portada.txt'), 'portada nueva' + String.fromCharCode(10));
await evaluate(`document.querySelector('[data-act="refresh"]').click()`);
for (let i = 0; i < 30 && !(await evaluate(`!!document.querySelector('#publish-form')`)); i++) await sleep(200);
await evaluate(`(() => { const f = document.querySelector('#publish-form'); f.message.value = 'Portada nueva'; f.requestSubmit(); })()`);
for (let i = 0; i < 50 && !(await evaluate(`!!document.querySelector('[data-act="merge"]')`)); i++) await sleep(200);
if (!(await evaluate(`document.querySelector('.state-line').textContent.includes('¿Has terminado?')`))) problems.push('ramas: en una rama al día no ofrece juntarla');
await evaluate(`document.querySelector('[data-act="merge"]').click()`);
for (let i = 0; i < 30 && !(await evaluate(`!!document.querySelector('#modal[open] form')`)); i++) await sleep(200);
if (!(await evaluate(`document.querySelector('#modal').textContent.includes('Portada nueva')`))) problems.push('ramas: la vista previa de juntar no enseña el commit');
await shot('43d-juntar');
await evaluate(`document.querySelector('#modal form').requestSubmit()`);
for (let i = 0; i < 50 && !(await evaluate(`document.querySelector('[data-act="branches"]')?.textContent.includes('main')`)); i++) await sleep(200);
if (!existsSync(path.join(clonePath, 'portada.txt')) || (await git(clonePath, 'rev-parse', '--abbrev-ref', 'HEAD')).stdout.trim() !== 'main') problems.push('ramas: juntar no deja la rama en main');
await evaluate(`document.querySelector('[data-act="push"]')?.click()`);
for (let i = 0; i < 50 && !(await evaluate(`document.querySelector('.state-line').textContent.includes('Todo al día')`)); i++) await sleep(200);
if ((await git(repo, 'log', '-5', '--format=%s', 'refs/heads/main')).stdout.includes('Portada nueva') !== true) problems.push('ramas: lo juntado no llegó a Minigit');
await evaluate(`window.confirm = () => false; document.querySelector('[data-act="branches"]').click()`);
for (let i = 0; i < 20 && !(await evaluate(`!!document.querySelector('#modal [data-delete="nueva-portada"]')`)); i++) await sleep(100);
await evaluate(`window.confirm = (q) => !q.includes('también'); document.querySelector('#modal [data-delete="nueva-portada"]').click()`);
for (let i = 0; i < 30 && (await git(clonePath, 'rev-parse', '--verify', '-q', 'refs/heads/nueva-portada')).code === 0; i++) await sleep(200);
if ((await git(clonePath, 'rev-parse', '--verify', '-q', 'refs/heads/nueva-portada')).code === 0) problems.push('ramas: borrar no quita la rama juntada');
// Pie: quién lo ha hecho y la versión; sin la app de escritorio, no se buscan actualizaciones.
if (!(await evaluate(`document.querySelector('.sidebar-foot').textContent.includes('Creado por Sergio Bernabé')`))) problems.push('el pie no dice quién lo ha creado');
if (!(await evaluate(`document.querySelector('#check-update').hidden`))) problems.push('sin la app de escritorio se ofrece buscar actualizaciones');
// Ajustes: conectores con su estado y poner al día a mano.
await open('#/ajustes');
if ((await evaluate(`document.querySelectorAll('.badge.ok').length`)) < 4) problems.push('ajustes: no se ven los conectores con credenciales y el disco');
// Tu firma en los commits: se guarda en la configuración global de git (aquí, la de la prueba).
if ((await evaluate(`document.querySelector('#identity-form').email.value`)) !== 'ana@example.invalid') problems.push('ajustes: la firma no muestra el correo de git');
await evaluate(`(() => { const f = document.querySelector('#identity-form'); f.email.value = 'ana@firma.example'; f.requestSubmit(); })()`);
const globalEmail = async () => (await git(tmp, 'config', '--global', 'user.email')).stdout.trim();
for (let i = 0; i < 30 && (await globalEmail()) !== 'ana@firma.example'; i++) await sleep(200);
if ((await globalEmail()) !== 'ana@firma.example') problems.push('ajustes: la firma no se guardó en git');
await shot('44-ajustes-firma');
await evaluate(`document.querySelector('[data-action="reconcile"]').click()`);
for (let i = 0; i < 50 && !(await evaluate(`document.querySelector('#reconcile-facts').textContent.includes('reintentos')`)); i++) await sleep(200);
if (!(await evaluate(`document.querySelector('#reconcile-facts').textContent.includes('reintentos')`))) problems.push('ajustes: "Poner al día ahora" no muestra la vuelta');
await settle();
await shot('05b-ajustes-al-dia');
// Actividad: lo hecho en el navegador aparece, y el filtro por tipo funciona.
await open('#/actividad?espejo=proyecto-antiguo');
await shot('40-actividad');
for (const text of ['Repositorio de GitHub convertido en el espejo proyecto-antiguo', 'Issue #1 creada en GitLab', 'Issue #1 cerrada en GitLab', 'luis invitado con permiso de escritura']) {
  if (!(await evaluate(`document.querySelector('#activity-list').textContent.includes(${JSON.stringify(text)})`))) problems.push(`la actividad no muestra "${text}"`);
}
await open('#/actividad?espejo=proyecto-antiguo&tipo=issue');
if ((await evaluate(`document.querySelectorAll('#activity-list > li').length`)) !== 2) problems.push('el filtro de actividad por tipo no deja solo las issues');
// Inicio: tus proyectos por pestañas, buscar, "Nuevo proyecto" con el atajo "n" y una carpeta conectada con "Hazlo por mí".
{
  // Un repositorio de GitHub que aún no está en Minigit (aparece al pulsar Actualizar).
  await git(tmp, 'init', '-q', '--bare', '--initial-branch=main', repoDir('github', 'ana', 'extra'));
  await git(work, 'push', '-q', repoDir('github', 'ana', 'extra'), 'main');
  await open('#/');
  await evaluate(`document.querySelector('[data-act="refresh"]').click()`);
  for (let i = 0; i < 30 && (await evaluate(`document.querySelector('[data-act="refresh"]').disabled`)); i++) await sleep(200);
  await settle();
  await evaluate(`document.querySelector('.tabs [data-tab="minigit"]').click()`);
  await settle();
  await shot('01-inicio');
  const tabNames = await evaluate(`[...document.querySelectorAll('.tabs [data-tab]')].map((b) => b.dataset.tab)`);
  if (JSON.stringify(tabNames) !== JSON.stringify(['minigit', 'github', 'gitlab'])) problems.push(`inicio: pestañas ${JSON.stringify(tabNames)}`);
  if (!(await evaluate(`document.querySelector('.tabs [data-tab="github"]').textContent.includes('GitHub · ana')`))) problems.push('inicio: la pestaña de GitHub no dice la cuenta');
  const chips = await evaluate(`[...document.querySelectorAll('.project-list li')].find((li) => li.textContent.includes('web-principal'))?.querySelectorAll('.chip').length`);
  if (chips !== 2) problems.push(`inicio: web-principal debería mostrar sus 2 servicios y muestra ${chips}`);
  await evaluate(`(() => { const i = document.querySelector('#home-search'); i.value = 'docu'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await sleep(200);
  const found = await evaluate(`document.querySelectorAll('.project-list > li').length`);
  if (found !== 1) problems.push(`inicio: buscar "docu" muestra ${found} proyectos, no 1`);
  await evaluate(`(() => { const i = document.querySelector('#home-search'); i.value = ''; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await evaluate(`document.querySelector('.tabs [data-tab="github"]').click()`);
  await settle();
  await shot('01b-inicio-github');
  const githubRows = await evaluate(`[...document.querySelectorAll('.project-list > li')].map((li) => li.querySelector('strong')?.textContent)`);
  if (JSON.stringify(githubRows) !== JSON.stringify(['extra'])) problems.push(`inicio: la pestaña de GitHub muestra ${JSON.stringify(githubRows)}`);
  const rowHeight = await evaluate(`document.querySelector('.project-list > li').getBoundingClientRect().height`);
  if (rowHeight > 120) problems.push(`inicio: una fila de GitHub mide ${rowHeight}px (descuadrada)`);
  // Pasar a Minigit uno solo: se marca y se elige arriba.
  await pickRow('extra');
  await bulk('adopt');
  for (let i = 0; i < 20 && !(await evaluate(`!!document.querySelector('#modal[open] form')`)); i++) await sleep(100);
  await evaluate(`document.querySelector('#modal form').requestSubmit()`);
  for (let i = 0; i < 100 && !(await evaluate(`document.querySelectorAll('.project-list > li').length === 0 && /Conversión terminada/.test(document.querySelector('#batch h3')?.textContent ?? '')`)); i++) await sleep(200);
  if ((await git(repoDir('gitlab', 'ana', 'extra'), 'rev-parse', '--verify', '-q', 'refs/heads/main')).code !== 0) problems.push('inicio: "Pasar a Minigit" no copió el repositorio a GitLab');
  if ((await evaluate(`document.querySelector('.tabs [data-tab="github"] .count').textContent`)) !== '0') problems.push('inicio: tras pasarlo a Minigit sigue contando en GitHub');
  await evaluate(`document.querySelector('[data-act="batch-dismiss"]')?.click()`);
  await sleep(200);
  if (await evaluate(`!!document.querySelector('#batch')`)) problems.push('inicio: la tarjeta de la conversión no se cierra');
  await evaluate(`document.querySelector('.tabs [data-tab="minigit"]').click()`);
  await settle();

  // Compartidos contigo: dos de un curso antiguo y uno de la empresa; se ocultan los del curso de una vez.
  for (const [owner, name] of [['curso-2023', 'html'], ['curso-2023', 'javascript'], ['empresa', 'sgi']]) await git(tmp, 'init', '-q', '--bare', '--initial-branch=main', repoDir('gitlab', owner, name));
  await evaluate(`document.querySelector('[data-act="refresh"]').click()`);
  for (let i = 0; i < 30 && (await evaluate(`document.querySelector('[data-act="refresh"]').disabled`)); i++) await sleep(200);
  await evaluate(`document.querySelector('.tabs [data-tab="compartidos"]')?.click()`);
  await settle();
  await shot('01d-inicio-compartidos');
  if ((await evaluate(`document.querySelectorAll('.project-list > li').length`)) !== 3) problems.push('inicio: compartidos contigo no muestra los 3 de otros');
  await evaluate(`window.confirm = () => true; document.querySelector('[data-act="hide-group"][data-group="curso-2023"]').click()`);
  for (let i = 0; i < 30 && (await evaluate(`document.querySelectorAll('.project-list > li').length`)) !== 1; i++) await sleep(200);
  await evaluate(`location.reload()`);
  for (let i = 0; i < 50 && !(await evaluate(`!!document.querySelector('.tabs [data-tab="compartidos"]')`)); i++) await sleep(200);
  await evaluate(`document.querySelector('.tabs [data-tab="compartidos"]').click()`);
  await settle();
  const sharedLeft = await evaluate(`[...document.querySelectorAll('.project-list > li strong')].map((s) => s.textContent)`);
  if (JSON.stringify(sharedLeft) !== JSON.stringify(['empresa/sgi (GitLab)'])) problems.push(`inicio: tras ocultar el grupo y recargar quedan ${JSON.stringify(sharedLeft)}`);
  // "Ver ocultos" los enseña y al desmarcarlo se vuelven a ocultar.
  const rowsNow = () => evaluate(`[...document.querySelectorAll('.project-list > li strong')].map((s) => s.textContent).sort()`);
  const toggle = async (id: string, on: boolean) => {
    await evaluate(`(() => { const b = document.querySelector('#${id}'); if (b.checked !== ${on}) b.click(); })()`);
    await sleep(300);
  };
  await toggle('show-hidden', true);
  if ((await rowsNow()).length !== 3) problems.push(`inicio: con "Ver ocultos" marcado se ven ${JSON.stringify(await rowsNow())}`);
  await toggle('show-hidden', false);
  if (JSON.stringify(await rowsNow()) !== JSON.stringify(['empresa/sgi (GitLab)'])) problems.push(`inicio: al desmarcar "Ver ocultos" se ven ${JSON.stringify(await rowsNow())}`);
  // Un repositorio archivado en GitHub: solo con "Ver archivados".
  await git(tmp, 'init', '-q', '--bare', '--initial-branch=main', repoDir('github', 'ana', 'viejo-curso'));
  await evaluate(`document.querySelector('[data-act="refresh"]').click()`);
  for (let i = 0; i < 30 && (await evaluate(`document.querySelector('[data-act="refresh"]').disabled`)); i++) await sleep(200);
  await evaluate(`document.querySelector('.tabs [data-tab="github"]').click()`);
  await settle();
  if ((await rowsNow()).includes('viejo-curso')) problems.push('inicio: un archivado se ve sin marcar "Ver archivados"');
  await toggle('show-archived', true);
  if (!(await rowsNow()).includes('viejo-curso')) problems.push(`inicio: con "Ver archivados" no se ve el archivado: ${JSON.stringify(await rowsNow())}`);
  await toggle('show-archived', false);
  if ((await rowsNow()).includes('viejo-curso')) problems.push('inicio: al desmarcar "Ver archivados" el archivado sigue a la vista');
  // Desde la barra: desarchivarlo y hacerlo público (en la plataforma).
  await toggle('show-archived', true);
  await pickRow('viejo-curso');
  const offered = await evaluate(`[...document.querySelectorAll('#bulk-actions [data-bulk]')].filter((b) => !b.disabled).map((b) => b.dataset.bulk)`);
  const isPrivate = await evaluate(`[...document.querySelectorAll('.project-list > li')].find((l) => l.textContent.includes('viejo-curso')).textContent.includes('Privado')`);
  const [makeIt, already] = isPrivate ? ['public', 'private'] : ['private', 'public'];
  for (const id of ['adopt', 'download', 'web', 'unarchive', makeIt, 'hide']) if (!offered.includes(id)) problems.push(`inicio: la barra no ofrece "${id}" para un archivado`);
  for (const id of ['archive', already, 'show', 'retry', 'open-folder']) if (offered.includes(id)) problems.push(`inicio: la barra ofrece "${id}" sin que valga`);
  await shot('01e-inicio-barra');
  if (await evaluate(`document.querySelectorAll('#bulk-actions button[disabled]').length`)) problems.push('inicio: la barra enseña acciones desactivadas (deberían no verse)');
  if (await evaluate(`document.querySelector('#clear-picks').hidden`)) problems.push('inicio: con algo marcado no se ve "Quitar marcas"');
  await bulk('unarchive');
  for (let i = 0; i < 30 && settingsStore.get(repoDir('github', 'ana', 'viejo-curso'))?.archived !== false; i++) await sleep(200);
  if (settingsStore.get(repoDir('github', 'ana', 'viejo-curso'))?.archived !== false) problems.push('inicio: "Desarchivar" no llegó a la plataforma');
  await settle();
  await pickRow('viejo-curso');
  await evaluate(`window.confirm = () => true`);
  await bulk(makeIt);
  for (let i = 0; i < 30 && settingsStore.get(repoDir('github', 'ana', 'viejo-curso'))?.private !== !isPrivate; i++) await sleep(200);
  if (settingsStore.get(repoDir('github', 'ana', 'viejo-curso'))?.private !== !isPrivate) problems.push(`inicio: "${makeIt}" no llegó a la plataforma`);
  await settle();
  // Descargar: la primera vez pide la carpeta de trabajo; baja directo del servicio.
  const workDir = path.join(tmp, 'mis proyectos');
  mkdirSync(workDir, { recursive: true });
  await pickRow('viejo-curso');
  await bulk('download');
  for (let i = 0; i < 20 && !(await evaluate(`!!document.querySelector('#modal[open] form')`)); i++) await sleep(100);
  await evaluate(`(() => { const f = document.querySelector('#modal form'); f.path.value = ${JSON.stringify(workDir)}; f.requestSubmit(); })()`);
  for (let i = 0; i < 50 && !existsSync(path.join(workDir, 'viejo-curso', '.git')); i++) await sleep(200);
  if (!existsSync(path.join(workDir, 'viejo-curso', '.git'))) problems.push('inicio: "Descargar" no bajó el repositorio a la carpeta de trabajo');
  await settle();
  if (!(await evaluate(`[...document.querySelectorAll('.project-list > li')].find((l) => l.textContent.includes('viejo-curso'))?.textContent.includes('mis proyectos')`))) problems.push('inicio: tras descargarlo no se ve su carpeta');

  // Borrar para siempre: sin clave manda a Ajustes; la clave se pone allí; con una mala no borra; con la buena,
  // lo borra en el servicio (la carpeta descargada se queda).
  const waitModal = async () => {
    for (let i = 0; i < 20 && !(await evaluate(`document.querySelector('#modal').open`)); i++) await sleep(100);
  };
  // Si ya se sabe que al token le falta el permiso para borrar, lo dice sin pedir la clave.
  const refreshHome = async () => {
    await evaluate(`document.querySelector('[data-act="refresh"]').click()`);
    for (let i = 0; i < 30 && (await evaluate(`document.querySelector('[data-act="refresh"]')?.disabled`)); i++) await sleep(200);
    await settle();
  };
  tokenScopes['github'] = { missing: [{ name: 'delete_repo', why: 'Hace falta para Borrar repositorios desde Minigit.', feature: 'delete' }], howToFix: 'Márcalo en GitHub.' };
  await refreshHome();
  await pickRow('viejo-curso');
  await bulk('delete');
  await waitModal();
  if (!(await evaluate(`!document.querySelector('#modal form') && document.querySelector('#modal').textContent.includes('le falta el permiso delete_repo')`))) problems.push('borrar: no avisa de que al token le falta el permiso para borrar');
  await shot('01g-inicio-borrar-sin-permiso');
  await evaluate(`document.querySelector('#modal').close()`);
  delete tokenScopes['github'];
  await refreshHome();
  await pickRow('viejo-curso');
  if (!(await bulk('delete'))) problems.push('borrar: la barra no ofrece "Borrar" para un repositorio tuyo');
  await waitModal();
  if (!(await evaluate(`!document.querySelector('#modal form') && /clave para borrar/.test(document.querySelector('#modal').textContent)`))) problems.push('borrar: sin clave no manda a ponerla en Ajustes');
  await evaluate(`document.querySelector('#modal a[href="#/ajustes"]').click()`);
  await settle();
  await evaluate(`(() => { const f = document.querySelector('#key-form'); f.key.value = 'abuela-1932'; f.repeat.value = 'abuela-1932'; f.requestSubmit(); })()`);
  for (let i = 0; i < 30 && !(await evaluate(`!!document.querySelector('#key-form [name=current]')`)); i++) await sleep(100);
  if (!(await evaluate(`!!document.querySelector('#key-form [name=current]')`))) problems.push('ajustes: guardar la clave para borrar no la deja puesta');
  await shot('09-ajustes-clave');
  await open('#/');
  await toggle('show-archived', true);
  await pickRow('viejo-curso');
  await bulk('delete');
  await waitModal();
  await shot('01f-inicio-borrar');
  expectedErrors.push(`${base}/api/projects/delete`);
  await evaluate(`(() => { const f = document.querySelector('#modal form'); f.key.value = 'otra'; f.requestSubmit(); })()`);
  await sleep(800);
  if (!(await evaluate(`document.querySelector('#modal').open`)) || !existsSync(repoDir('github', 'ana', 'viejo-curso'))) problems.push('borrar: con la clave mala se cerró o borró');
  await evaluate(`(() => { const f = document.querySelector('#modal form'); f.key.value = 'abuela-1932'; f.requestSubmit(); })()`);
  for (let i = 0; i < 50 && existsSync(repoDir('github', 'ana', 'viejo-curso')); i++) await sleep(200);
  if (existsSync(repoDir('github', 'ana', 'viejo-curso'))) problems.push(`borrar: no se borró en el servicio (aviso: ${await evaluate("document.querySelector('#toast').textContent")})`);
  if (!existsSync(path.join(workDir, 'viejo-curso', '.git'))) problems.push('borrar: se llevó también la carpeta descargada');
  await settle();
  if ((await rowsNow()).includes('viejo-curso')) problems.push('borrar: sigue saliendo en Inicio');
  await toggle('show-archived', false);
  await evaluate(`document.querySelector('.tabs [data-tab="minigit"]').click()`);
  await settle();

  // Conectar una carpeta (sin git) al proyecto vacío "herramientas": primer commit, origin a Minigit y subida.
  const folder = path.join(tmp, 'carpeta nueva');
  mkdirSync(folder, { recursive: true });
  await writeFile(path.join(folder, 'index.html'), '<h1>Hola</h1>\n');
  // Es algo de este ordenador: se hace desde Este equipo, eligiendo el proyecto.
  await open('#/equipo');
  await evaluate(`document.querySelector('[data-act="link-folder"]').click()`);
  for (let i = 0; i < 20 && !(await evaluate(`!!document.querySelector('#modal[open] form')`)); i++) await sleep(100);
  await evaluate(`(() => { const f = document.querySelector('#modal form'); f.path.value = ${JSON.stringify(folder)}; f.path.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  for (let i = 0; i < 30 && !(await evaluate(`/primer commit/.test(document.querySelector('#folder-preview')?.textContent ?? '')`)); i++) await sleep(200);
  await evaluate(`(() => { const f = document.querySelector('#modal form'); f.mirror.value = 'herramientas'; f.mirror.onchange(); })()`);
  await shot('01c-conectar-carpeta');
  await evaluate(`document.querySelector('#modal form').requestSubmit()`);
  for (let i = 0; i < 100 && (await evaluate(`document.querySelector('#modal').open`)); i++) await sleep(200);
  const tools = path.join(tmp, 'data', 'repos', 'herramientas.git');
  for (let i = 0; i < 50 && (await git(tools, 'rev-parse', '--verify', '-q', 'refs/heads/main')).code !== 0; i++) await sleep(200);
  if ((await git(tools, 'log', '-1', '--format=%s', 'main')).stdout.trim() !== 'Primer commit') problems.push('inicio: conectar una carpeta no subió su primer commit a Minigit');
  if ((await git(folder, 'remote', 'get-url', 'origin')).stdout.trim().replace(/\\/g, '/').toLowerCase() !== tools.replace(/\\/g, '/').toLowerCase()) problems.push('inicio: la carpeta no quedó con origin en Minigit');

  // "Nuevo proyecto" con el atajo "n", desde otra carpeta: se crea en GitHub y GitLab y se sube.
  const second = path.join(tmp, 'mi proyecto nuevo');
  mkdirSync(second, { recursive: true });
  await writeFile(path.join(second, 'leeme.txt'), 'nuevo\n');
  await open('#/');
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'n', text: 'n' });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'n' });
  for (let i = 0; i < 20 && !(await evaluate(`!!document.querySelector('#modal[open] form')`)); i++) await sleep(100);
  if (!(await evaluate(`document.querySelector('#modal').open`))) problems.push('el atajo "n" no abrió "Nuevo proyecto"');
  await evaluate(`(() => { const f = document.querySelector('#modal form'); f.path.value = ${JSON.stringify(second)}; f.path.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  for (let i = 0; i < 30 && !(await evaluate(`document.querySelector('#modal form').name.value === 'mi-proyecto-nuevo' && /primer commit/.test(document.querySelector('#folder-preview')?.textContent ?? '')`)); i++) await sleep(200);
  await shot('06-nuevo-proyecto');
  await evaluate(`document.querySelector('#modal form').requestSubmit()`);
  for (let i = 0; i < 75 && !existsSync(repoDir('gitlab', 'ana', 'mi-proyecto-nuevo')); i++) await sleep(200);
  for (let i = 0; i < 75 && (await git(repoDir('gitlab', 'ana', 'mi-proyecto-nuevo'), 'rev-parse', '--verify', '-q', 'refs/heads/main')).code !== 0; i++) await sleep(200);
  if ((await git(repoDir('gitlab', 'ana', 'mi-proyecto-nuevo'), 'rev-parse', '--verify', '-q', 'refs/heads/main')).code !== 0) problems.push(`nuevo proyecto: lo de la carpeta no llegó a GitLab (aviso: ${await evaluate("document.querySelector('#toast').textContent")}; Minigit: ${(await git(path.join(tmp, 'data', 'repos', 'mi-proyecto-nuevo.git'), 'for-each-ref')).stdout.trim() || 'vacío'})`);
  if ((await git(repoDir('github', 'ana', 'mi-proyecto-nuevo'), 'rev-parse', '--verify', '-q', 'refs/heads/main')).code !== 0) problems.push('nuevo proyecto: lo de la carpeta no llegó a GitHub');
  await settle();
  await shot('06b-inicio-con-nuevo');
}

// App de escritorio: otro Minigit en modo escritorio, con las cuentas guardadas cifradas en su carpeta.
{
  const { StoredConnectorSetup } = await import(root + 'src/infrastructure/out/connectors/setup.ts');
  const { CredentialVault, FileKeyStore } = await import(root + 'src/infrastructure/out/vault/vault.ts');
  const deskConfig = loadConfig({ MINIGIT_PORT: '4991', MINIGIT_DATA_DIR: 'escritorio' }, tmp);
  const deskSecrets = await loadSecrets(deskConfig);
  const vaultDir = path.join(tmp, 'escritorio', 'secrets');
  const opened = await StoredConnectorSetup.open({ store: new CredentialVault(vaultDir, [new FileKeyStore(vaultDir)]), env: {} });
  const newer = { current: '0.2.0', available: '0.3.0', page: 'https://servicio.example/minigit/releases/v0.3.0', canInstall: true, checkedAt: new Date().toISOString(), error: null, installing: false };
  const desk = createMinigit({
    config: deskConfig,
    secrets: deskSecrets,
    connectors: opened.connectors,
    connectorSetup: opened.setup,
    logger: createLogger({ format: 'text', level: 'error', write: () => undefined }),
    desktop: {
      autostart: async () => true,
      setAutostart: async () => undefined,
      openWindow: async () => undefined,
      openLink: async () => undefined,
      quit: () => undefined,
      // Hay una versión nueva publicada (para ver el aviso).
      update: () => newer,
      checkUpdate: async () => newer,
      installUpdate: async () => ({ ...newer, installing: true }),
    },
  });
  await new Promise<void>((r) => desk.server.listen(4991, '127.0.0.1', r));
  // Entrar como lo hace la app al abrir el navegador: con un código de un solo uso.
  await send('Page.navigate', { url: `http://127.0.0.1:4991/entrar?codigo=${desk.auth.loginCode()}` });
  await settle();
  for (let i = 0; i < 30 && !(await evaluate(`!document.querySelector('#app').hidden`)); i++) await sleep(100);
  if (!(await evaluate(`!document.querySelector('#app').hidden && document.querySelector('#login').hidden`))) problems.push('escritorio: el código de entrada no abrió la sesión');
  await open('#/cuentas');
  await shot('50-escritorio-cuentas');
  if (await evaluate(`document.querySelector('#check-update').hidden`)) problems.push('escritorio: no se ve "Buscar actualizaciones"');
  if (!(await evaluate(`!document.querySelector('#update-banner').hidden && !!document.querySelector('#update-banner [data-update="install"]') && document.querySelector('#update-banner').textContent.includes('0.3.0')`))) problems.push('escritorio: con una versión nueva no sale el aviso con "Actualizar"');
  await shot('50b-escritorio-version-nueva');
  await evaluate(`document.querySelector('#update-banner [data-update="later"]').click()`);
  if (!(await evaluate(`document.querySelector('#update-banner').hidden`))) problems.push('escritorio: "Más tarde" no quita el aviso');
  if (!(await evaluate(`document.body.textContent.includes('Todavía no has conectado ninguna cuenta')`))) problems.push('escritorio: sin cuentas no dice que no hay ninguna');
  if (await evaluate(`document.querySelectorAll('.card.account').length`)) problems.push('escritorio: sin cuentas no debería haber tarjetas');
  // Añadir cuenta → GitLab: la ventana explica cómo crear el token y su página.
  const addFrom = async (family: string) => {
    await evaluate(`document.querySelector('[data-act="add-menu"]').click()`);
    await evaluate(`document.querySelector('[data-act="add"][data-family="${family}"]').click()`);
    for (let i = 0; i < 20 && !(await evaluate(`!!document.querySelector('#modal[open] form')`)); i++) await sleep(100);
  };
  await addFrom('gitlab');
  await sleep(400);
  await shot('51-escritorio-nueva-cuenta');
  if ((await evaluate(`document.querySelector('#modal [data-action="token-page"]').title`)) !== 'https://gitlab.com/-/user_settings/personal_access_tokens?name=Minigit&description=Minigit&scopes=api,write_repository') problems.push('escritorio: la página del token de GitLab no es la esperada');
  if ((await evaluate(`document.querySelector('#token-host').textContent`)) !== 'gitlab.com') problems.push('escritorio: no dice en qué servidor se crea el token');
  if (await evaluate(`!!document.querySelector('#modal form').account`)) problems.push('escritorio: pide nombre para la primera cuenta de un servicio');
  await evaluate(`(() => { const f = document.querySelector('#modal form'); f.querySelector('details').open = true; f['f:URL'].value = 'https://127.0.0.1:1'; f['f:URL'].dispatchEvent(new Event('input', { bubbles: true })); })()`);
  if ((await evaluate(`document.querySelector('#modal [data-action="token-page"]').title`)) !== 'https://127.0.0.1:1/-/user_settings/personal_access_tokens?name=Minigit&description=Minigit&scopes=api,write_repository') problems.push('escritorio: con otro servidor, la página del token no cambia');
  await evaluate(`(() => { const f = document.querySelector('#modal form'); f['f:TOKEN'].value = 'glpat-de-prueba'; f.requestSubmit(); })()`);
  for (let i = 0; i < 50 && (await evaluate(`document.querySelector('#modal').open`)); i++) await sleep(200);
  await settle();
  // Una segunda cuenta del mismo servicio necesita nombre.
  await addFrom('gitlab');
  if (!(await evaluate(`!!document.querySelector('#modal form').account`))) problems.push('escritorio: la segunda cuenta de un servicio no pide nombre');
  await evaluate(`(() => { const f = document.querySelector('#modal form'); f.account.value = 'trabajo'; f['f:TOKEN'].value = 'glpat-otro'; f.querySelector('details').open = true; f['f:URL'].value = 'https://127.0.0.1:2'; f.requestSubmit(); })()`);
  for (let i = 0; i < 50 && (await evaluate(`document.querySelector('#modal').open`)); i++) await sleep(200);
  await settle();
  await shot('52-escritorio-cuenta-guardada');
  const deskCards = await evaluate(`[...document.querySelectorAll('.card.account h3')].map((h) => h.textContent.replace(/\\s+/g, ' ').trim())`);
  if (JSON.stringify(deskCards) !== JSON.stringify(['GitLab El token falla', 'GitLab (trabajo) El token falla'])) problems.push(`escritorio: tarjetas ${JSON.stringify(deskCards)}`);
  if ((await evaluate(`document.querySelectorAll('.card.account [data-act="change"].primary').length`)) !== 2) problems.push('escritorio: con el token fallando, "Cambiar token" no se destaca');
  const stored = await readFile(path.join(vaultDir, 'credentials.enc'), 'utf8').catch(() => '');
  if (!stored || stored.includes('glpat-de-prueba')) problems.push('escritorio: la cuenta no se guardó cifrada');
  // Quitar una.
  await evaluate(`window.confirm = () => true; document.querySelectorAll('.card.account [data-act="remove"]')[1].click()`);
  for (let i = 0; i < 30 && (await evaluate(`document.querySelectorAll('.card.account').length`)) !== 1; i++) await sleep(200);
  if ((await evaluate(`document.querySelectorAll('.card.account').length`)) !== 1) problems.push('escritorio: quitar una cuenta no la quita');
  await open('#/ajustes');
  if (!(await evaluate(`!!document.querySelector('#desktop-card #autostart')?.checked`))) problems.push('escritorio: Ajustes no muestra el arranque automático');
  await shot('53-escritorio-ajustes');
  await new Promise((r) => desk.server.close(r));
  desk.close();
  // De vuelta al Minigit de antes (la cookie de sesión es por equipo, no por puerto: se entra otra vez).
  await send('Page.navigate', { url: base + '/' });
  await settle();
  await evaluate(`fetch('/api/session', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: ${JSON.stringify(secrets.apiToken)} }) })`);
  await send('Page.navigate', { url: base + '/' });
  await settle();
}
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
