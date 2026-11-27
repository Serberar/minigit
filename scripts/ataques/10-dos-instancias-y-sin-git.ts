import { fileURLToPath } from 'node:url';
// Dos instancias de Minigit sobre la misma carpeta de datos.
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const project = fileURLToPath(new URL('../../', import.meta.url));
const tmp = await mkdtemp(path.join(tmpdir(), 'mg-r7-'));
const cfg = path.join(tmp, 'gitconfig');
await writeFile(cfg, '');
const token = 't'.repeat(40);
const launch = (port: number, waitMs = 2500) =>
  new Promise<{ child: ChildProcess; out: string }>((resolve) => {
    const child = spawn(process.execPath, ['src/main.ts'], {
      cwd: project,
      env: { ...process.env, GIT_CONFIG_GLOBAL: cfg, GIT_CONFIG_NOSYSTEM: '1', MINIGIT_PORT: String(port), MINIGIT_DATA_DIR: path.join(tmp, 'data'), MINIGIT_API_TOKEN: token },
    });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    const done = () => resolve({ child, get out() { return out; } } as { child: ChildProcess; out: string });
    child.on('exit', done);
    setTimeout(done, waitMs);
  });

const a = await launch(4997);
const b = await launch(4998, 40000);
console.log(`instancia A: ${a.child.exitCode === null ? 'en marcha' : `salió (${a.child.exitCode})`}`);
console.log(`instancia B (mismos datos): ${b.child.exitCode === null ? 'en marcha' : `salió (${b.child.exitCode}): ${b.out.trim().split('\n').at(-1)}`}`);

if (a.child.exitCode === null && b.child.exitCode === null) {
  // Cada una da de alta 20 espejos a la vez.
  const create = (port: number, i: number) =>
    fetch(`http://127.0.0.1:${port}/api/mirrors`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: `p${port}-${i}`, targets: [{ platform: 'github', remote: `https://github.com/u/r${port}${i}.git` }, { platform: 'gitlab', remote: `https://gitlab.com/u/r${port}${i}.git` }] }),
    }).then((r) => r.status);
  const statuses = await Promise.all([...Array.from({ length: 20 }, (_, i) => create(4997, i)), ...Array.from({ length: 20 }, (_, i) => create(4998, i))]);
  const saved = JSON.parse(await readFile(path.join(tmp, 'data', 'mirrors.json'), 'utf8')).mirrors.length;
  console.log(`40 altas repartidas entre las dos: ${statuses.filter((s) => s === 201).length} con 201; guardadas en disco: ${saved}`);
}
a.child.kill();
b.child.kill();
await new Promise((r) => setTimeout(r, 500));
await rm(tmp, { recursive: true, force: true }).catch(() => undefined);

// Sin git en el PATH.
const nogit = await new Promise<string>((resolve) => {
  const child = spawn(process.execPath, ['src/main.ts'], { cwd: project, env: { SystemRoot: process.env['SystemRoot'] ?? '', PATH: path.dirname(process.execPath), MINIGIT_PORT: '4999', MINIGIT_DATA_DIR: path.join(tmpdir(), 'mg-r7-nogit') } });
  let out = '';
  child.stdout.on('data', (d) => (out += d));
  child.stderr.on('data', (d) => (out += d));
  child.on('exit', (code) => resolve(`salió (${code}): ${out.trim().split('\n').at(-1)}`));
  setTimeout(async () => {
    const r = await fetch('http://127.0.0.1:4999/healthz').then((x) => x.status).catch(() => 'sin respuesta');
    child.kill();
    resolve(`arrancó igualmente (healthz ${r}) sin avisar de que falta git`);
  }, 2500);
});
console.log(`sin git en el PATH -> ${nogit}`);
await rm(path.join(tmpdir(), 'mg-r7-nogit'), { recursive: true, force: true }).catch(() => undefined);
process.exit(0);
