import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  appWindowArgs,
  appWindowBrowsers,
  desktopDataDir,
  freePort,
  openAppWindow,
  openExternal,
  openInBrowser,
  pngToIco,
  readRunning,
  systemAutostart,
  WindowsAutostart,
  windowsLauncher,
  windowsLauncherFile,
  windowsShortcut,
  writeRunning,
} from '../../src/infrastructure/config/desktop.ts';
import { fileLogWriter } from '../../src/infrastructure/config/log-file.ts';
import { HttpAuth } from '../../src/infrastructure/in/http/auth.ts';
import { startTray, trayLine } from '../../src/infrastructure/in/tray/tray.ts';
import { DesktopNotifier } from '../../src/infrastructure/out/notify/desktop-notifier.ts';

const WIN = process.platform === 'win32';
const TRAY = fileURLToPath(new URL('../../src/infrastructure/in/tray/windows-tray.ps1', import.meta.url));
const ps = (args: string[]) =>
  new Promise<{ code: number; stderr: string }>((resolve) =>
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', ...args], { windowsHide: true, timeout: 60_000 }, (e, _o, stderr) => resolve({ code: e ? 1 : 0, stderr: String(stderr) })),
  );

describe('app de escritorio: lo que necesita del sistema', () => {
  let tmp: string;
  before(async () => {
    tmp = await mkdtemp(path.join(tmpdir(), 'minigit escritorio '));
  });
  after(() => rm(tmp, { recursive: true, force: true }));

  it('carpeta de datos de cada sistema, o la que se pida', () => {
    assert.equal(desktopDataDir({ LOCALAPPDATA: 'C:\\Users\\ana\\AppData\\Local' }, 'win32', 'C:\\Users\\ana'), path.join('C:\\Users\\ana\\AppData\\Local', 'Minigit'));
    assert.equal(desktopDataDir({}, 'darwin', '/Users/ana'), path.join('/Users/ana', 'Library', 'Application Support', 'Minigit'));
    assert.equal(desktopDataDir({}, 'linux', '/home/ana'), path.join('/home/ana', '.local', 'share', 'minigit'));
    assert.equal(desktopDataDir({ XDG_DATA_HOME: '/datos' }, 'linux', '/home/ana'), path.join('/datos', 'minigit'));
    assert.equal(desktopDataDir({ MINIGIT_DATA_DIR: tmp }, 'linux', '/home/ana'), path.resolve(tmp));
    assert.equal(desktopDataDir({ MINIGIT_DATA_DIR: '/otra' }, 'linux', '/home/ana', ['--background', `--data-dir=${tmp}`]), path.resolve(tmp), 'el argumento manda');
  });

  it('busca un puerto libre saltándose los ocupados', async () => {
    const busy = createServer();
    await new Promise<void>((r) => busy.listen(0, '127.0.0.1', r));
    const port = (busy.address() as { port: number }).port;
    try {
      // Con margen: otras pruebas en paralelo pueden estar usando los puertos de al lado.
      const free = await freePort(port, '127.0.0.1', 50);
      assert.notEqual(free, port);
      assert.ok(free > port && free < port + 50);
      await assert.rejects(freePort(port, '127.0.0.1', 1), /No hay ningún puerto libre/);
    } finally {
      busy.close();
    }
  });

  it('recuerda la app en marcha; un archivo raro es como si no hubiera ninguna', async () => {
    await writeRunning(tmp, { port: 7171, pid: 42 });
    assert.deepEqual(await readRunning(tmp), { port: 7171, pid: 42 });
    await writeFile(path.join(tmp, 'desktop.json'), '{"port":"x"}');
    assert.equal(await readRunning(tmp), null);
    for (const bad of ['{"port":0,"pid":1}', '{"port":99999,"pid":1}', '{"port":7171,"pid":-3}']) {
      await writeFile(path.join(tmp, 'desktop.json'), bad);
      assert.equal(await readRunning(tmp), null, bad);
    }
    await writeFile(path.join(tmp, 'desktop.json'), 'no es json');
    assert.equal(await readRunning(tmp), null);
  });

  it('ventana de aplicación: Edge primero y después Chrome; con un perfil propio y sin barra de direcciones', async () => {
    const env = { 'ProgramFiles(x86)': 'C:\PF86', ProgramFiles: 'C:\PF', LOCALAPPDATA: 'C:\L' };
    const win = appWindowBrowsers('win32', env);
    assert.equal(win[0], path.join('C:\PF86', 'Microsoft', 'Edge', 'Application', 'msedge.exe'));
    assert.ok(win.indexOf(path.join('C:\PF', 'Google', 'Chrome', 'Application', 'chrome.exe')) > win.indexOf(path.join('C:\L', 'Microsoft', 'Edge', 'Application', 'msedge.exe')));
    assert.ok(appWindowBrowsers('linux', { PATH: ['/usr/bin', '/opt/x'].join(path.delimiter) }).includes(path.join('/usr/bin', 'google-chrome')));
    assert.deepEqual(appWindowArgs('http://127.0.0.1:7171/entrar?codigo=abc', 'C:\datos\ventana'), [
      '--app=http://127.0.0.1:7171/entrar?codigo=abc',
      '--user-data-dir=C:\datos\ventana',
      '--no-first-run',
      '--no-default-browser-check',
      '--window-size=1280,860',
    ]);
    for (const url of ['https://atacante.example/', 'http://127.0.0.1:7171/" --disable-web-security', 'file:///C:/x']) {
      await assert.rejects(openAppWindow(url, tmp, 'win32', () => true), /no permitida/, url);
    }
  });

  it('los enlaces externos solo pueden ser páginas https normales', async () => {
    for (const url of ['http://github.com/x', 'file:///C:/Windows/calc.exe', 'https://github.com/x" & calc', 'https://user:pw@github.com/', 'javascript:alert(1)', 'https://github.com/a b', 'ms-settings:']) {
      await assert.rejects(openExternal(url), /no permitida/, url);
    }
  });

  it('el navegador solo abre direcciones de este equipo', async () => {
    for (const url of ['https://atacante.example/', 'http://127.0.0.1:7171/" & calc', 'file:///C:/Windows/System32/calc.exe', 'http://127.0.0.1.atacante.example:80/', 'http://127.0.0.1:7171/a b']) {
      await assert.rejects(openInBrowser(url), /no permitida/, url);
    }
  });

  it('el lanzador de Windows arranca sin ventana y solo pasa --background', () => {
    const vbs = windowsLauncher(['C:\\Program Files\\nodejs\\node.exe', 'C:\\Users\\Ana María\\minigit\\src\\desktop.ts'], 'D:\\Mis datos\\Minigit');
    assert.ok(
      vbs.includes('CreateObject("WScript.Shell").Run """C:\\Program Files\\nodejs\\node.exe"" ""C:\\Users\\Ana María\\minigit\\src\\desktop.ts"" ""--data-dir=D:\\Mis datos\\Minigit"" --hidden" & args, 0, False'),
      vbs,
    );
    // Con el .exe, el programa es él solo.
    assert.ok(windowsLauncher(['C:\\Users\\ana\\AppData\\Local\\Programs\\Minigit\\Minigit.exe'], 'D:\\x').includes('.Run """C:\\Users\\ana\\AppData\\Local\\Programs\\Minigit\\Minigit.exe"" ""--data-dir=D:\\x"" --hidden" & args'));
    assert.match(vbs, /If WScript\.Arguments\(i\) = "--background" Then/);
    assert.ok(vbs.includes('\r\n'), 'finales de línea de Windows');
  });

  it('arranque al iniciar sesión en macOS y Linux: un archivo con la orden bien escapada', async () => {
    const argv = ['/usr/local/bin/node', '/home/ana/mis cosas/minigit/src/desktop.ts', '--background'];
    const mac = systemAutostart(argv, 'darwin', tmp);
    assert.equal(await mac.enabled(), false);
    await mac.enable();
    const plist = await readFile(path.join(tmp, 'Library', 'LaunchAgents', 'org.minigit.desktop.plist'), 'utf8');
    assert.match(plist, /<string>\/home\/ana\/mis cosas\/minigit\/src\/desktop\.ts<\/string><string>--background<\/string>/);
    assert.match(plist, /<key>RunAtLoad<\/key><true\/>/);
    assert.equal(await mac.enabled(), true);
    await mac.disable();
    assert.equal(await mac.enabled(), false);
    const linux = systemAutostart([...argv, 'raro"$x'], 'linux', tmp, {});
    await linux.enable();
    const entry = await readFile(path.join(tmp, '.config', 'autostart', 'minigit.desktop'), 'utf8');
    assert.match(entry, /^Exec=\/usr\/local\/bin\/node "\/home\/ana\/mis cosas\/minigit\/src\/desktop\.ts" --background "raro\\"\\\$x"$/m);
    await linux.disable();
  });

  it('un .ico con la imagen PNG dentro', () => {
    const png = Buffer.alloc(40);
    png.write('\x89PNG', 0, 'latin1');
    png.writeUInt32BE(256, 16);
    png.writeUInt32BE(256, 20);
    const ico = pngToIco(png);
    assert.deepEqual([ico.readUInt16LE(2), ico.readUInt16LE(4), ico[6], ico.readUInt32LE(14), ico.readUInt32LE(18)], [1, 1, 0, 40, 22]);
    assert.throws(() => pngToIco(Buffer.from('GIF89a................')), /PNG/);
  });

  it('el registro en archivo no pasa de su tamaño', async () => {
    const file = path.join(tmp, 'log', 'minigit.log');
    const write = fileLogWriter(file, 100);
    for (let i = 0; i < 20; i++) write(`línea ${i} ${'x'.repeat(20)}`);
    assert.ok((await stat(file)).size <= 100);
    assert.ok(existsSync(`${file}.1`));
    assert.match(await readFile(file, 'utf8'), /línea 19/);
  });

  it('el código de entrada sirve una sola vez y caduca', () => {
    let now = 1_000_000;
    const auth = new HttpAuth({ apiToken: 'a'.repeat(40), hookToken: 'b'.repeat(40), now: () => now });
    const code = auth.loginCode();
    assert.match(code, /^[A-Za-z0-9_-]{32}$/);
    assert.equal(auth.redeemLoginCode(code), true);
    assert.equal(auth.redeemLoginCode(code), false, 'una sola vez');
    const late = auth.loginCode(1000);
    now += 1001;
    assert.equal(auth.redeemLoginCode(late), false, 'caducado');
    assert.equal(auth.redeemLoginCode(''), false);
  });

  it('los avisos del escritorio no se repiten con cada reintento', async () => {
    const shown: string[] = [];
    let now = 0;
    const n = new DesktopNotifier(async (t, x) => void shown.push(`${t}: ${x}`), () => now);
    const issue = { mirror: 'web', branch: 'main', status: 'pending', commit: 'a'.repeat(40), base: null, failed: [{ platform: 'uno', label: 'UNO' }] } as never;
    await n.syncIssue(issue);
    await n.syncIssue(issue);
    assert.deepEqual(shown, ['web / main: No se pudo replicar en UNO; se reintentará solo.']);
    now += 7 * 60 * 60 * 1000;
    await n.syncIssue(issue);
    assert.equal(shown.length, 2, 'pasadas unas horas, se recuerda');
    await n.incident({ mirror: 'web', title: 'No se pudo traer un cambio', detail: 'x' } as never);
    assert.equal(shown.length, 3);
  });

  it('la línea de aviso de la bandeja no rompe su formato', () => {
    assert.equal(trayLine('a\tb\nc', 'x\r\ny\tz'), 'a b c\tx y z\n');
    assert.equal(trayLine('t', 'x'.repeat(400)).length, 't\t'.length + 250 + 1);
  });

  it('Linux: la ventana propia recibe la dirección, manda sus órdenes y termina con la app', { skip: process.platform !== 'linux' }, async () => {
    const file = path.join(tmp, 'ventana.py');
    const out = path.join(tmp, 'recibido');
    writeFileSync(file, `import sys\nfor l in sys.stdin:\n  open(${JSON.stringify(out)}, 'a').write(l)\n  print('sync', flush=True)\nopen(${JSON.stringify(out)}, 'a').write('fin')\n`);
    const url = 'http://127.0.0.1:7171/entrar?codigo=abc';
    let tray: ReturnType<typeof startTray> | null = null;
    const command = await new Promise((resolve, reject) => {
      tray = startTray({ script: TRAY, messages: path.join(tmp, 'm2'), window: { file, profile: path.join(tmp, 'perfil') }, onCommand: resolve, onError: reject, platform: 'linux' });
      assert.equal(tray.open?.(url), true);
    });
    assert.equal(command, 'sync');
    tray!.close();
    for (let i = 0; i < 50 && !readFileSync(out, 'utf8').endsWith('fin'); i++) await new Promise((r) => setTimeout(r, 100));
    assert.equal(readFileSync(out, 'utf8'), `abrir ${url}\nfin`);
  });

  it('el script de la bandeja va con BOM (PowerShell 5.1 lee así los acentos) y fuera de Windows no hay icono', async () => {
    assert.deepEqual([...readFileSync(TRAY).subarray(0, 3)], [0xef, 0xbb, 0xbf]);
    const tray = startTray({ script: TRAY, messages: path.join(tmp, 'm'), onCommand: () => assert.fail(), onError: () => assert.fail(), platform: 'linux' });
    await tray.notify('a', 'b');
    tray.close();
    assert.ok(!existsSync(path.join(tmp, 'm')));
  });

  describe('en Windows de verdad', { skip: !WIN && 'solo en Windows' }, () => {
    it('arranque al iniciar sesión en el registro (en una llave de pruebas)', async () => {
      const key = 'HKCU\\Software\\MinigitPruebas\\Run';
      const a = new WindowsAutostart('wscript.exe "C:\\Datos con espacios\\minigit.vbs" --background', { key, name: 'MinigitPrueba' });
      try {
        assert.equal(await a.enabled(), false);
        await a.enable();
        assert.equal(await a.enabled(), true);
        const stored = await new Promise<string>((r) => execFile('reg.exe', ['query', key, '/v', 'MinigitPrueba'], { windowsHide: true }, (_e, out) => r(String(out))));
        assert.ok(stored.includes('REG_SZ    wscript.exe "C:\\Datos con espacios\\minigit.vbs" --background'), `la orden se guarda con sus comillas: ${stored}`);
        await a.enable();
        assert.equal(await a.enabled(), true, 'activar dos veces no falla');
        await a.disable();
        assert.equal(await a.enabled(), false);
        await a.disable();
      } finally {
        await new Promise((r) => execFile('reg.exe', ['delete', 'HKCU\\Software\\MinigitPruebas', '/f'], { windowsHide: true }, r));
      }
    });

    it('el lanzador arranca de verdad desde una carpeta con espacios y eñes, y solo pasa --background', async () => {
      const dir = path.join(tmp, 'carpeta ñandú');
      await mkdir(dir, { recursive: true });
      const marker = path.join(dir, 'marca.txt');
      const script = path.join(dir, 'app.mjs');
      await writeFile(script, `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(marker)}, JSON.stringify(process.argv.slice(2)));`);
      const vbs = path.join(dir, 'lanzador.vbs');
      await writeFile(vbs, windowsLauncherFile(windowsLauncher([process.execPath, script], path.join(dir, 'datos ñ'))));
      await new Promise((r) => execFile('wscript.exe', [vbs, '--background', '--otra'], { windowsHide: true }, r));
      for (let i = 0; i < 100 && !existsSync(marker); i++) await new Promise((r) => setTimeout(r, 100));
      assert.deepEqual(JSON.parse(await readFile(marker, 'utf8')), [`--data-dir=${path.join(dir, 'datos ñ')}`, '--hidden', '--background']);
    });

    it('dibuja el icono y crea un acceso directo', async () => {
      const png = path.join(tmp, 'icono.png');
      const r = await ps(['-File', TRAY, '-ExportIcon', png]);
      assert.equal(r.code, 0, r.stderr);
      const ico = pngToIco(await readFile(png));
      assert.equal(ico.readUInt32LE(14), (await stat(png)).size);
      await writeFile(path.join(tmp, 'minigit.ico'), ico);
      const lnk = path.join(tmp, 'Menú Inicio', 'Minigit.lnk');
      await windowsShortcut({ file: lnk, target: 'C:\\Windows\\System32\\wscript.exe', args: `"${path.join(tmp, 'minigit.vbs')}"`, icon: path.join(tmp, 'minigit.ico'), workdir: tmp });
      assert.ok((await stat(lnk)).size > 0);
    });

    it('el icono de la bandeja arranca, sigue en marcha y se cierra', async () => {
      const errors: unknown[] = [];
      // Sin icono ni aviso a la vista: la prueba no debe enseñar nada en la pantalla de quien la pasa.
      const tray = startTray({ script: TRAY, messages: path.join(tmp, 'tray.msg'), onCommand: () => undefined, onError: (e) => errors.push(e), silent: true });
      await tray.notify('Minigit', 'Prueba de aviso');
      // PowerShell tarda en arrancar (más si el equipo está ocupado): se espera a que lea el aviso.
      for (let i = 0; i < 75 && existsSync(path.join(tmp, 'tray.msg')); i++) await new Promise((r) => setTimeout(r, 200));
      tray.close();
      assert.deepEqual(errors, []);
      // El aviso se ha leído (el archivo ya no está).
      assert.ok(!existsSync(path.join(tmp, 'tray.msg')), 'el icono leyó el aviso');
    });
  });
});
