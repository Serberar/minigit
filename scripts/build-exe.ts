// Construye Minigit.exe: un solo ejecutable con Node y toda la app dentro (también la interfaz web y el icono
// de la bandeja), con las "aplicaciones de un solo ejecutable" de Node.
//   node scripts/build-exe.ts        → dist/Minigit.exe (o dist/minigit fuera de Windows)
//
// 1. esbuild junta todo el código en un solo script CommonJS (lo único que admite Node en el ejecutable).
// 2. Los archivos que la app lee del disco (web/, el script de la bandeja, package.json) van como "assets";
//    al arrancar se extraen una vez a <datos de la app>/app/<versión> y la app los usa desde ahí.
// 3. node --experimental-sea-config prepara el blob y postject lo inyecta en una copia de node.exe.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pngToIco } from '../src/infrastructure/config/desktop.ts';

const root = fileURLToPath(new URL('../', import.meta.url));
const dist = path.join(root, 'dist');
const require = createRequire(import.meta.url);
const { build } = require('esbuild') as typeof import('esbuild');
const { inject } = require('postject') as { inject: (file: string, name: string, data: Buffer, options: Record<string, unknown>) => Promise<void> };

const files = (dir: string): string[] =>
  readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(`${dir}/${e.name}`) : [`${dir}/${e.name}`]));

// Lo que la app necesita en el disco, con su ruta relativa a la raíz del proyecto (así no cambia nada en el código).
const assets = [...files('web'), 'src/infrastructure/in/tray/windows-tray.ps1', 'package.json'].sort();
const version = (JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')) as { version: string }).version;
// Identifica esta construcción: si cambia el código o un archivo, se extrae en otra carpeta.
const hash = createHash('sha256');
for (const f of [...assets, ...files('src').filter((f) => f.endsWith('.ts'))].sort()) hash.update(f).update(readFileSync(path.join(root, f)));
const buildId = `${version}-${hash.digest('hex').slice(0, 12)}`;

// Se ejecuta antes que nada: extrae los archivos (una vez por construcción) y da la dirección "falsa" de
// src/desktop.ts dentro de esa carpeta, que es lo que el código usa como import.meta.url.
const banner = `
var __minigitUrl = (function () {
  var path = require('node:path'), fs = require('node:fs'), os = require('node:os'), url = require('node:url');
  var sea = require('node:sea');
  if (!sea.isSea()) return url.pathToFileURL(path.join(__dirname, '..', 'src', 'desktop.ts')).href;
  var home = os.homedir();
  var data = process.platform === 'win32' ? path.join(process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'Minigit')
    : process.platform === 'darwin' ? path.join(home, 'Library', 'Application Support', 'Minigit')
    : path.join(process.env.XDG_DATA_HOME || path.join(home, '.local', 'share'), 'minigit');
  // MINIGIT_APP_DIR: otra carpeta (para pruebas).
  var apps = process.env.MINIGIT_APP_DIR || path.join(data, 'app');
  var base = path.join(apps, ${JSON.stringify(buildId)});
  if (!fs.existsSync(path.join(base, '.completo'))) {
    // Se escribe aparte y se mueve al final: dos arranques a la vez no ven nunca una carpeta a medias.
    var tmp = base + '.' + process.pid + '.tmp';
    fs.rmSync(tmp, { recursive: true, force: true });
    ${JSON.stringify(assets)}.forEach(function (key) {
      var file = path.join(tmp, key);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, Buffer.from(sea.getAsset(key)));
    });
    fs.writeFileSync(path.join(tmp, '.completo'), '');
    try { fs.renameSync(tmp, base); } catch (e) { fs.rmSync(tmp, { recursive: true, force: true }); if (!fs.existsSync(path.join(base, '.completo'))) throw e; }
    // Las de construcciones anteriores ya no hacen falta, salvo que haya una app en marcha: puede estar usándolas
    // (en Linux se borrarían igual y se quedaría sin interfaz).
    var enUso = false;
    try { process.kill(JSON.parse(fs.readFileSync(path.join(process.env.MINIGIT_DATA_DIR || data, 'desktop.json'), 'utf8')).pid, 0); enUso = true; } catch (e) {}
    if (!enUso) try { fs.readdirSync(apps).forEach(function (d) { if (d !== ${JSON.stringify(buildId)}) try { fs.rmSync(path.join(apps, d), { recursive: true, force: true }); } catch (e) {} }); } catch (e) {}
  }
  return url.pathToFileURL(path.join(base, 'src', 'desktop.ts')).href;
})();
`;

rmSync(dist, { recursive: true, force: true });
mkdirSync(dist, { recursive: true });
const bundle = path.join(dist, 'minigit.cjs');
await build({
  entryPoints: [path.join(root, 'src', 'desktop.ts')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node24',
  outfile: bundle,
  define: { 'import.meta.url': '__minigitUrl' },
  banner: { js: banner },
  legalComments: 'none',
  logLevel: 'warning',
});

const blob = path.join(dist, 'sea-prep.blob');
const config = path.join(dist, 'sea-config.json');
writeFileSync(
  config,
  JSON.stringify(
    {
      main: bundle,
      output: blob,
      disableExperimentalSEAWarning: true,
      useCodeCache: false,
      useSnapshot: false,
      execArgv: ['--disable-warning=ExperimentalWarning'],
      assets: Object.fromEntries(assets.map((a) => [a, path.join(root, a)])),
    },
    null,
    2,
  ),
);
execFileSync(process.execPath, ['--experimental-sea-config', config], { stdio: 'inherit' });

const exe = path.join(dist, process.platform === 'win32' ? 'Minigit.exe' : 'minigit');
copyFileSync(process.execPath, exe);
if (process.platform === 'win32') {
  // Icono y datos del programa (antes de inyectar la app: después podrían perderse sus recursos).
  const png = path.join(dist, 'icono.png');
  execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(root, 'src', 'infrastructure', 'in', 'tray', 'windows-tray.ps1'), '-ExportIcon', png], { stdio: 'inherit', windowsHide: true });
  const ico = path.join(dist, 'minigit.ico');
  writeFileSync(ico, pngToIco(readFileSync(png)));
  const { rcedit } = (await import('rcedit')) as { rcedit: (exe: string, options: Record<string, unknown>) => Promise<void> };
  await rcedit(exe, {
    icon: ico,
    'file-version': version,
    'product-version': version,
    'version-string': { ProductName: 'Minigit', FileDescription: 'Minigit', InternalName: 'Minigit', OriginalFilename: 'Minigit.exe', LegalCopyright: 'MIT' },
  });
}
await inject(exe, 'NODE_SEA_BLOB', readFileSync(blob), {
  sentinelFuse: 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2',
  ...(process.platform === 'darwin' ? { machoSegmentName: 'NODE_SEA' } : {}),
});

// Comprobación rápida: el ejecutable arranca y dice su versión.
const said = execFileSync(exe, ['--version'], { encoding: 'utf8', windowsHide: true }).trim();
if (said !== version) throw new Error(`El ejecutable no responde bien (--version dio "${said}").`);
console.log(`${path.relative(root, exe)} (${(statSync(exe).size / 1024 / 1024).toFixed(0)} MB, versión ${said}, construcción ${buildId})`);
