// Ejecuta en serie todos los scripts de ataque de esta carpeta y resume si alguno falla al ejecutarse.
// Los resultados de cada uno hay que leerlos: lo esperado está en agent.md.
//   node scripts/ataques/todos.ts            todos
//   node scripts/ataques/todos.ts 07 11      solo los que empiezan por esos números
import { spawn } from 'node:child_process';
import { readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = fileURLToPath(new URL('./', import.meta.url));
const project = fileURLToPath(new URL('../../', import.meta.url));
const only = process.argv.slice(2);
const scripts = readdirSync(dir)
  .filter((f) => /^\d\d-.*\.ts$/.test(f))
  .filter((f) => only.length === 0 || only.some((prefix) => f.startsWith(prefix)))
  .sort();

let broken = 0;
for (const script of scripts) {
  console.log(`\n=== ${script}`);
  const code = await new Promise<number | null>((resolve) => {
    const child = spawn(process.execPath, [path.join(dir, script)], {
      cwd: project,
      stdio: 'inherit',
      // Versiones cortas del fuzzer y de la prueba de concurrencia; súbelas a mano para una pasada larga.
      env: { N: '1000', OPS: '30', ...process.env },
    });
    child.on('exit', resolve);
  });
  // En Windows, Node puede terminar con un aviso de libuv al salir con process.exit: no es un fallo del script.
  if (code !== 0 && code !== 3221226505) {
    broken += 1;
    console.log(`>>> ${script} terminó con código ${code}`);
  }
}
console.log(`\n${scripts.length} scripts, ${broken} con error de ejecución.`);
process.exit(broken === 0 ? 0 : 1);
