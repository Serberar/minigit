// Cuarta ronda: sesiones, fuerza bruta, entorno de git y credenciales del sistema.
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';

const root = new URL('../../', import.meta.url).href;
const { createMinigit } = await import(root + 'src/bootstrap.ts');
const { loadConfig } = await import(root + 'src/infrastructure/config/config.ts');
const { loadSecrets } = await import(root + 'src/infrastructure/config/secrets.ts');
const { runGit } = await import(root + 'src/infrastructure/out/git/run-git.ts');
const { GitRemote } = await import(root + 'src/infrastructure/out/git/git-remote.ts');
const { BareRepositoryProvisioner } = await import(root + 'src/infrastructure/out/git/bare-repository-provisioner.ts');
const { LocalConnector } = await import(root + 'test/support/local-connector.ts');
const { mirrorName, branchName, commitSha, remoteUrl } = await import(root + 'src/domain/values.ts');
const { platformId } = await import(root + 'src/domain/platform.ts');

const tmp = await mkdtemp(path.join(tmpdir(), 'mg-r4-'));
const slash = (p: string) => p.split(path.sep).join('/');
const helperLog = path.join(tmp, 'helper-usado.txt');
const helper = path.join(tmp, 'helper.sh');
await writeFile(helper, `#!/bin/sh\necho "llamado: $1" >> '${slash(helperLog)}'\necho username=sergio\necho password=CREDENCIAL-GUARDADA\n`);
const cfg = path.join(tmp, 'gitconfig');
// Un gestor de credenciales como el del sistema (aquí uno que deja rastro).
await writeFile(cfg, `[user]\n\tname = x\n\temail = x@x\n[credential]\n\thelper = !sh '${slash(helper)}'\n`);
Object.assign(process.env, { GIT_CONFIG_GLOBAL: cfg, GIT_CONFIG_NOSYSTEM: '1' });
console.warn = () => undefined;
const g = (cwd: string, ...a: string[]) => runGit(a, { cwd });

const port = 4991;
const config = loadConfig({ MINIGIT_PORT: String(port), MINIGIT_DATA_DIR: 'data' }, tmp);
const secrets = await loadSecrets(config);
const { server } = createMinigit({ config, secrets, gitProtocols: ['file'], connectors: [new LocalConnector('github', 'GitHub'), new LocalConnector('gitlab', 'GitLab')] });
await new Promise<void>((r) => server.listen(port, '127.0.0.1', r));
const base = `http://127.0.0.1:${port}`;

// 1) ¿Cerrar sesión invalida la cookie robada?
{
  const login = await fetch(`${base}/api/session`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: secrets.apiToken }) });
  const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0]!;
  await fetch(`${base}/api/session`, { method: 'DELETE', headers: { Cookie: cookie } });
  const reuse = await fetch(`${base}/api/mirrors`, { headers: { Cookie: cookie } });
  console.log(`1) cookie reutilizada después de cerrar sesión -> ${reuse.status}`);
}

// 2) Fuerza bruta contra el token por Bearer (sin pasar por el inicio de sesión).
{
  const t0 = Date.now();
  const statuses = new Map<number, number>();
  for (let i = 0; i < 300; i++) {
    const r = await fetch(`${base}/api/mirrors`, { headers: { Authorization: `Bearer intento-${i}` } });
    statuses.set(r.status, (statuses.get(r.status) ?? 0) + 1);
    await r.text();
  }
  console.log(`2) 300 tokens falsos por Bearer en ${Date.now() - t0} ms -> ${JSON.stringify(Object.fromEntries(statuses))}`);
}

// 3) Variables de entorno de git heredadas (por ejemplo, si Minigit se lanza desde un hook o un script).
{
  const other = path.join(tmp, 'otro.git');
  await g(tmp, 'init', '-q', '--bare', other);
  const repos = new BareRepositoryProvisioner({ reposDir: path.join(tmp, 'envrepos'), serverUrl: base, hookHeaderFile: path.join(tmp, 'h') });
  process.env['GIT_DIR'] = other;
  let created: string;
  try {
    await repos.provision(mirrorName('envtest'));
    created = existsSync(path.join(tmp, 'envrepos', 'envtest.git', 'HEAD')) ? 'creado en su sitio' : 'NO creado en su sitio';
  } catch (e) {
    created = `error: ${(e as Error).message.slice(0, 80)}`;
  }
  const otherHooks = (await g(tmp, 'config', '--file', path.join(other, 'config'), '--get', 'core.hookspath')).stdout.trim();
  delete process.env['GIT_DIR'];
  console.log(`3) con GIT_DIR apuntando a otro repositorio -> espejo ${created}; configuración escrita en el otro repo: ${otherHooks || '(nada)'}`);
}

// 4) ¿Usa git las credenciales guardadas del sistema cuando el conector no tiene token?
{
  const auth = createServer((req, res) => {
    res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="plataforma"' });
    res.end();
  });
  await new Promise<void>((r) => auth.listen(0, '127.0.0.1', r));
  const authPort = (auth.address() as AddressInfo).port;
  await g(tmp, 'init', '-q', '--bare', path.join(tmp, 'repos', 'm.git'));
  const w = path.join(tmp, 'w');
  await g(tmp, 'init', '-q', '--initial-branch=main', w);
  await writeFile(path.join(w, 'a'), 'a');
  await g(w, 'add', '.');
  await g(w, 'commit', '-q', '-m', 'a');
  const sha = (await g(w, 'rev-parse', 'HEAD')).stdout.trim();
  await g(w, 'push', '-q', path.join(tmp, 'repos', 'm.git'), 'main');
  const git = new GitRemote({ reposDir: path.join(tmp, 'repos'), credentials: { authHeader: () => null, secrets: () => [] }, allowedProtocols: ['http'], timeoutMs: 20000 });
  const out = await git.push({ mirror: mirrorName('m'), platform: platformId('github'), remote: remoteUrl(`http://127.0.0.1:${authPort}/u/r.git`), branch: branchName('main'), commit: commitSha(sha) });
  const used = existsSync(helperLog) ? (await readFile(helperLog, 'utf8')).trim().replace(/\n/g, ', ') : 'no';
  console.log(`4) push sin token a una plataforma que pide login -> ${out.result}; gestor de credenciales del sistema usado: ${used}`);
  auth.close();
}

server.close();
server.closeAllConnections?.();
await rm(tmp, { recursive: true, force: true }).catch(() => undefined);
process.exit(0);
