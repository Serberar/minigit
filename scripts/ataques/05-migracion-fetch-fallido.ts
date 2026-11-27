// ¿Qué pasa si la primera migración falla a mitad del fetch?
import { appendFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const root = new URL('../../', import.meta.url).href;
const { createMinigit } = await import(root + 'src/bootstrap.ts');
const { loadConfig } = await import(root + 'src/infrastructure/config/config.ts');
const { loadSecrets } = await import(root + 'src/infrastructure/config/secrets.ts');
const { runGit } = await import(root + 'src/infrastructure/out/git/run-git.ts');
const { LocalConnector } = await import(root + 'test/support/local-connector.ts');

const tmp = await mkdtemp(path.join(tmpdir(), 'mg-mig-'));
const cfg = path.join(tmp, 'gitconfig');
await writeFile(cfg, '[user]\n\tname = x\n\temail = x@x\n');
Object.assign(process.env, { GIT_CONFIG_GLOBAL: cfg, GIT_CONFIG_NOSYSTEM: '1' });
console.warn = () => undefined;
const g = (cwd: string, ...a: string[]) => runGit(a, { cwd });

// Origen con "main" y "dev" normales, y una rama que no se puede escribir como archivo en este equipo
// (nombre demasiado largo, metido en packed-refs como lo tienen las plataformas).
const src = path.join(tmp, 'src.git');
await g(tmp, 'init', '-q', '--bare', '--initial-branch=main', src);
const w = path.join(tmp, 'w');
await g(tmp, 'init', '-q', '--initial-branch=main', w);
await writeFile(path.join(w, 'a'), 'a');
await g(w, 'add', '.');
await g(w, 'commit', '-q', '-m', 'a');
await g(w, 'branch', 'dev');
await g(w, 'push', '-q', src, 'main', 'dev');
const sha = (await g(w, 'rev-parse', 'HEAD')).stdout.trim();
await appendFile(path.join(src, 'packed-refs'), `${sha} refs/heads/${'z'.repeat(300)}\n`);

const dst = path.join(tmp, 'dst.git');
await g(tmp, 'init', '-q', '--bare', dst);

const port = 4972;
const config = loadConfig({ MINIGIT_PORT: String(port), MINIGIT_DATA_DIR: 'data' }, tmp);
const secrets = await loadSecrets(config);
const { server } = createMinigit({ config, secrets, gitProtocols: ['file'], connectors: [new LocalConnector('github', 'GitHub'), new LocalConnector('gitlab', 'GitLab')] });
await new Promise<void>((r) => server.listen(port, '127.0.0.1', r));
const api = async (method: string, p: string, body?: unknown) => {
  const res = await fetch(`http://127.0.0.1:${port}${p}`, { method, headers: { Authorization: `Bearer ${secrets.apiToken}`, 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
  return `${res.status} ${(await res.text()).slice(0, 140)}`;
};
await api('POST', '/api/mirrors', { name: 'mig', targets: [{ platform: 'github', remote: src }, { platform: 'gitlab', remote: dst }] });
console.log('1) migrar:', await api('POST', '/api/mirrors/mig/migrate', { source: 'github' }));
const local = await g(path.join(tmp, 'data', 'repos', 'mig.git'), 'for-each-ref', '--format=%(refname)');
console.log('   ramas que quedaron en el repositorio de Minigit:', JSON.stringify(local.stdout.trim().split('\n').filter(Boolean)));

// El origen se arregla (se quita la rama problemática) y se reintenta.
const { readFile } = await import('node:fs/promises');
const packed = await readFile(path.join(src, 'packed-refs'), 'utf8');
await writeFile(path.join(src, 'packed-refs'), packed.split('\n').filter((l) => !l.includes('zzzz')).join('\n'));
console.log('2) origen arreglado, migrar otra vez:', await api('POST', '/api/mirrors/mig/migrate', { source: 'github' }));
server.close();
await rm(tmp, { recursive: true, force: true }).catch(() => undefined);
process.exit(0);
