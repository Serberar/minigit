// Renombrar y borrar espejos mientras llegan push y sincronizaciones.
import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const root = new URL('../../', import.meta.url).href;
const { createMinigit } = await import(root + 'src/bootstrap.ts');
const { loadConfig } = await import(root + 'src/infrastructure/config/config.ts');
const { loadSecrets } = await import(root + 'src/infrastructure/config/secrets.ts');
const { runGit } = await import(root + 'src/infrastructure/out/git/run-git.ts');
const { LocalConnector } = await import(root + 'test/support/local-connector.ts');

const tmp = await mkdtemp(path.join(tmpdir(), 'mg-a21-'));
const cfg = path.join(tmp, 'gitconfig');
await writeFile(cfg, '[user]\n\tname = x\n\temail = x@x\n');
Object.assign(process.env, { GIT_CONFIG_GLOBAL: cfg, GIT_CONFIG_NOSYSTEM: '1' });
const internal: string[] = [];
console.error = (...a: unknown[]) => internal.push(String(a[1] ?? a[0]).split('\n')[0]!.slice(0, 160));
console.warn = () => undefined;
const env = { GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: '' };
const g = (cwd: string, ...a: string[]) => runGit(a, { cwd, env });

const port = 4968;
const base = `http://127.0.0.1:${port}`;
const config = loadConfig({ MINIGIT_PORT: String(port), MINIGIT_DATA_DIR: 'data', MINIGIT_PUBLIC_URL: base }, tmp);
const secrets = await loadSecrets(config);
const { server } = createMinigit({ config, secrets, gitProtocols: ['file'], connectors: [new LocalConnector('uno', 'Uno'), new LocalConnector('dos', 'Dos')] });
await new Promise<void>((r) => server.listen(port, '127.0.0.1', r));
const call = async (method: string, route: string, body?: unknown) => {
  const res = await fetch(base + route, { method, headers: { Authorization: `Bearer ${secrets.apiToken}`, 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
  return { status: res.status, data: (await res.json().catch(() => null)) as any };
};
const remotes: Record<string, string> = {};
for (const p of ['uno', 'dos']) {
  remotes[p] = path.join(tmp, 'r', `${p}.git`);
  await g(tmp, 'init', '-q', '--bare', '--initial-branch=main', remotes[p]!);
}
await call('POST', '/api/mirrors', { name: 'a', targets: [{ platform: 'uno', remote: remotes['uno'] }, { platform: 'dos', remote: remotes['dos'] }] });
const url = (name: string) => `http://u:${secrets.apiToken}@127.0.0.1:${port}/git/${name}.git`;

// 1) Renombrar mientras 6 clientes hacen push (cada uno a su rama) por HTTP.
{
  const pushes = Array.from({ length: 6 }, async (_, i) => {
    const w = path.join(tmp, `w${i}`);
    await g(tmp, 'init', '-q', '--initial-branch=main', w);
    await writeFile(path.join(w, `f${i}`), String(i));
    await g(w, 'add', '.');
    await g(w, 'commit', '-q', '-m', `c${i}`);
    const sha = (await g(w, 'rev-parse', 'HEAD')).stdout.trim();
    // Prueba con el nombre viejo y, si ya cambió, con el nuevo.
    let push = await g(w, 'push', url('a'), `HEAD:refs/heads/r${i}`);
    if (push.code !== 0) push = await g(w, 'push', url('b'), `HEAD:refs/heads/r${i}`);
    return { i, sha, ok: push.code === 0 };
  });
  await new Promise((r) => setTimeout(r, 150));
  const rename = await call('POST', '/api/mirrors/a/rename', { name: 'b' });
  const results = await Promise.all(pushes);
  await call('POST', '/api/mirrors/b/sync');
  const view = (await call('GET', '/api/mirrors/b')).data;
  let lost = 0;
  for (const r of results.filter((x) => x.ok)) {
    const inMinigit = (await g(path.join(tmp, 'data', 'repos', 'b.git'), 'rev-parse', '--verify', '-q', `refs/heads/r${r.i}`)).stdout.trim();
    const inPlatform = (await g(remotes['dos']!, 'rev-parse', '--verify', '-q', `refs/heads/r${r.i}`)).stdout.trim();
    if (inMinigit !== r.sha || inPlatform !== r.sha) lost++;
  }
  console.log(`1) renombrar con 6 push a la vez -> renombrado ${rename.status}; push aceptados ${results.filter((r) => r.ok).length}/6; perdidos ${lost}; ramas en el estado ${view.branches.length}; repo viejo existe: ${existsSync(path.join(tmp, 'data', 'repos', 'a.git'))}`);
}

// 2) Borrar mientras se sincroniza y llegan avisos.
{
  const sync = call('POST', '/api/mirrors/b/sync');
  const del = call('DELETE', '/api/mirrors/b', { confirm: 'b' });
  const [s, d] = await Promise.all([sync, del]);
  const after = await call('GET', '/api/mirrors');
  console.log(`2) borrar mientras sincroniza -> sync ${s.status}, borrar ${d.status}; espejos ${after.data.length}; repo local existe: ${existsSync(path.join(tmp, 'data', 'repos', 'b.git'))}; plataformas intactas: ${(await g(remotes['uno']!, 'for-each-ref', '--count=1')).stdout.trim() !== ''}`);
}

// 3) Renombres cruzados a la vez (a<->c) y a un nombre en uso.
{
  await call('POST', '/api/mirrors', { name: 'x', targets: [{ platform: 'uno', remote: path.join(tmp, 'r', 'x1.git') }, { platform: 'dos', remote: path.join(tmp, 'r', 'x2.git') }] });
  await call('POST', '/api/mirrors', { name: 'y', targets: [{ platform: 'uno', remote: path.join(tmp, 'r', 'y1.git') }, { platform: 'dos', remote: path.join(tmp, 'r', 'y2.git') }] });
  const [r1, r2] = await Promise.all([call('POST', '/api/mirrors/x/rename', { name: 'z' }), call('POST', '/api/mirrors/y/rename', { name: 'z' })]);
  const names = (await call('GET', '/api/mirrors')).data.map((m: { name: string }) => m.name).sort();
  console.log(`3) dos renombres al mismo nombre a la vez -> ${[r1.status, r2.status].sort()}; espejos: ${names.join(', ')}`);
}

console.log(`errores internos: ${internal.length}`, internal.slice(0, 3));
server.close();
server.closeAllConnections?.();
await rm(tmp, { recursive: true, force: true }).catch(() => undefined);
process.exit(0);
