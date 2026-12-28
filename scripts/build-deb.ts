// Construye el paquete de Debian/Ubuntu con el ejecutable ya compilado (npm run exe):
//   node scripts/build-deb.ts        → dist/minigit_<versión>_<arquitectura>.deb
// Instala /usr/bin/minigit, su icono y su entrada en el menú de aplicaciones. Los datos de cada usuario no se tocan.
import { execFileSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.platform !== 'linux') throw new Error('El paquete .deb se construye en Linux.');
const root = fileURLToPath(new URL('../', import.meta.url));
const dist = path.join(root, 'dist');
const exe = path.join(dist, 'minigit');
if (!existsSync(exe)) throw new Error('No hay ejecutable: constrúyelo antes con "npm run exe".');
const { version } = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')) as { version: string };
const arch = execFileSync('dpkg', ['--print-architecture'], { encoding: 'utf8' }).trim();

const pkg = path.join(dist, 'deb');
rmSync(pkg, { recursive: true, force: true });
const put = (from: string, to: string, mode = 0o644) => {
  const target = path.join(pkg, to);
  mkdirSync(path.dirname(target), { recursive: true, mode: 0o755 });
  copyFileSync(from, target);
  chmodSync(target, mode);
};
const write = (to: string, text: string) => {
  const target = path.join(pkg, to);
  mkdirSync(path.dirname(target), { recursive: true, mode: 0o755 });
  writeFileSync(target, text);
  chmodSync(target, 0o644);
};
put(exe, 'usr/bin/minigit', 0o755);
put(path.join(root, 'web', 'icono.png'), 'usr/share/icons/hicolor/256x256/apps/minigit.png');
put(path.join(root, 'linux', 'ventana.py'), 'usr/share/minigit/ventana.py');
put(path.join(root, 'LICENSE'), 'usr/share/doc/minigit/copyright');
write(
  'usr/share/applications/minigit.desktop',
  ['[Desktop Entry]', 'Type=Application', 'Name=Minigit', 'Comment=Replica tus repositorios git en varias plataformas', 'Exec=/usr/bin/minigit', 'Icon=minigit', 'Terminal=false', 'Categories=Development;RevisionControl;', 'StartupWMClass=minigit', ''].join('\n'),
);
write(
  'DEBIAN/control',
  [
    'Package: minigit',
    `Version: ${version}`,
    `Architecture: ${arch}`,
    'Maintainer: Sergio Bernabé <Serberar@users.noreply.github.com>',
    `Installed-Size: ${Math.ceil(statSync(exe).size / 1024)}`,
    // pkexec: para actualizarse. libsecret-tools: la clave que cifra los tokens va al llavero del escritorio.
    'Depends: libc6, libstdc++6, git, git-lfs, xdg-utils, libnotify-bin, libsecret-tools, pkexec | policykit-1, python3, python3-gi, gir1.2-gtk-3.0, gir1.2-webkit2-4.1, gir1.2-ayatanaappindicator3-0.1',
    'Section: vcs',
    'Priority: optional',
    'Homepage: https://github.com/Serberar/minigit',
    'Description: Replica tus repositorios git en varias plataformas',
    ' Mantiene tus repositorios iguales en todas tus cuentas de GitHub, GitLab y Forgejo.',
    '',
  ].join('\n'),
);
const deb = path.join(dist, `minigit_${version}_${arch}.deb`);
execFileSync('dpkg-deb', ['--root-owner-group', '--build', pkg, deb], { stdio: 'inherit' });
rmSync(pkg, { recursive: true, force: true });
