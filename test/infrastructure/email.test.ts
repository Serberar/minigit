import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer as createNetServer, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { TLSSocket, createServer as createTlsServer } from 'node:tls';
import { EmailNotifier } from '../../src/infrastructure/out/notify/email-notifier.ts';
import { sendMail, type SmtpOptions } from '../../src/infrastructure/out/notify/smtp.ts';

interface Received {
  auth: string | null;
  from: string;
  to: string[];
  data: string;
  secure: boolean;
}

// Servidor SMTP mínimo para pruebas: STARTTLS opcional, AUTH PLAIN y LOGIN, y guarda los mensajes.
function smtpServer(options: { starttls?: { key: string; cert: string }; implicitTls?: boolean; auth?: 'PLAIN' | 'LOGIN' }) {
  const received: Received[] = [];
  const handle = (raw: Socket | TLSSocket, secureFromStart: boolean) => {
    let socket: Socket | TLSSocket = raw;
    let secure = secureFromStart;
    let buffer = '';
    let inData = false;
    let current: Received = { auth: null, from: '', to: [], data: '', secure };
    let login: 'user' | 'pass' | null = null;
    let loginUser = '';
    const say = (line: string) => socket.write(`${line}\r\n`);
    const onData = (chunk: Buffer) => {
      buffer += chunk.toString('utf8');
      let index: number;
      while ((index = buffer.indexOf('\r\n')) !== -1) {
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        if (inData) {
          if (line === '.') {
            inData = false;
            received.push({ ...current, secure });
            current = { auth: current.auth, from: '', to: [], data: '', secure };
            say('250 OK');
          } else current.data += `${line}\r\n`;
          continue;
        }
        if (login === 'user') {
          loginUser = Buffer.from(line, 'base64').toString();
          login = 'pass';
          say('334 UGFzc3dvcmQ6');
          continue;
        }
        if (login === 'pass') {
          current.auth = `${loginUser}:${Buffer.from(line, 'base64').toString()}`;
          login = null;
          say('235 OK');
          continue;
        }
        const upper = line.toUpperCase();
        if (upper.startsWith('EHLO')) {
          const caps = ['250-prueba'];
          if (options.starttls && !secure) caps.push('250-STARTTLS');
          caps.push(`250 AUTH ${options.auth ?? 'PLAIN LOGIN'}`);
          caps.forEach(say);
        } else if (upper === 'STARTTLS') {
          say('220 Adelante');
          socket.removeListener('data', onData);
          const tls = new TLSSocket(socket, { isServer: true, key: options.starttls!.key, cert: options.starttls!.cert });
          socket = tls;
          secure = true;
          tls.on('data', onData);
        } else if (upper.startsWith('AUTH PLAIN ')) {
          const [, user, pass] = Buffer.from(line.slice(11), 'base64').toString().split('\0');
          current.auth = `${user}:${pass}`;
          say('235 OK');
        } else if (upper === 'AUTH LOGIN') {
          login = 'user';
          say('334 VXNlcm5hbWU6');
        } else if (upper.startsWith('MAIL FROM:')) {
          current.from = line.slice(10).replace(/[<>]/g, '');
          say('250 OK');
        } else if (upper.startsWith('RCPT TO:')) {
          current.to.push(line.slice(8).replace(/[<>]/g, ''));
          say('250 OK');
        } else if (upper === 'DATA') {
          inData = true;
          say('354 Adelante');
        } else if (upper === 'QUIT') {
          say('221 Adiós');
          socket.end();
        } else say('500 ?');
      }
    };
    socket.on('data', onData);
    socket.on('error', () => undefined);
    say('220 prueba ESMTP');
  };
  const server: Server = options.implicitTls
    ? createTlsServer({ key: options.starttls!.key, cert: options.starttls!.cert }, (s) => handle(s, true))
    : createNetServer((s) => handle(s, false));
  return { server, received };
}

const listen = (server: Server) =>
  new Promise<number>((resolve) => server.listen(0, '127.0.0.1', () => resolve((server.address() as { port: number }).port)));

function decode(data: string) {
  const [head = '', body = ''] = data.split('\r\n\r\n');
  const subject = /Subject: =\?UTF-8\?B\?([^?]+)\?=/.exec(head)?.[1] ?? '';
  return { head, subject: Buffer.from(subject, 'base64').toString(), text: Buffer.from(body.replace(/\r\n/g, ''), 'base64').toString() };
}

describe('avisos por correo', () => {
  let tmp: string;
  let key = '';
  let cert = '';

  before(async () => {
    tmp = await mkdtemp(path.join(tmpdir(), 'minigit correo '));
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost',
      '-keyout', path.join(tmp, 'key.pem'), '-out', path.join(tmp, 'cert.pem')], { stdio: 'ignore' });
    key = await readFile(path.join(tmp, 'key.pem'), 'utf8');
    cert = await readFile(path.join(tmp, 'cert.pem'), 'utf8');
  });

  after(() => rm(tmp, { recursive: true, force: true }));

  const mail = { to: ['yo@example.com'], subject: 'Asunto con ñ y\r\nBcc: intruso@example.com', text: 'Hola\n.\nlínea que empieza por punto' };

  it('STARTTLS con AUTH PLAIN: cifra antes de autenticarse y el mensaje llega entero', async () => {
    const { server, received } = smtpServer({ starttls: { key, cert } });
    const port = await listen(server);
    await sendMail({ host: 'localhost', port, secure: 'starttls', user: 'u', password: 'p', from: 'minigit@example.com', ca: cert }, mail);
    server.close();
    assert.equal(received.length, 1);
    const r = received[0]!;
    assert.equal(r.secure, true, 'cifrado');
    assert.equal(r.auth, 'u:p');
    assert.deepEqual(r.to, ['yo@example.com']);
    const { head, subject, text } = decode(r.data);
    assert.doesNotMatch(head, /Bcc/i, 'el asunto no puede colar cabeceras');
    assert.equal(subject, 'Asunto con ñ y Bcc: intruso@example.com');
    assert.equal(text, 'Hola\r\n.\r\nlínea que empieza por punto');
  });

  it('TLS directo con AUTH LOGIN', async () => {
    const { server, received } = smtpServer({ starttls: { key, cert }, implicitTls: true, auth: 'LOGIN' });
    const port = await listen(server);
    await sendMail({ host: 'localhost', port, secure: 'tls', user: 'u', password: 'p', from: 'minigit@example.com', ca: cert }, mail);
    server.close();
    assert.equal(received[0]?.auth, 'u:p');
  });

  it('rechaza un certificado en el que no confía', async () => {
    const { server } = smtpServer({ starttls: { key, cert } });
    const port = await listen(server);
    await assert.rejects(sendMail({ host: 'localhost', port, secure: 'starttls', user: 'u', password: 'p', from: 'minigit@example.com' }, mail), /cifrar/);
    server.close();
  });

  it('nunca manda la contraseña sin cifrar a otro equipo, ni sigue si el servidor no ofrece STARTTLS', async () => {
    const plain: SmtpOptions = { host: 'smtp.example.com', port: 25, secure: 'none', user: 'u', password: 'p', from: 'minigit@example.com' };
    await assert.rejects(sendMail(plain, mail), /sin cifrar/);
    const { server, received } = smtpServer({});
    const port = await listen(server);
    await assert.rejects(sendMail({ host: '127.0.0.1', port, secure: 'starttls', user: 'u', password: 'p', from: 'minigit@example.com' }, mail), /no ofrece STARTTLS/);
    assert.equal(received.length, 0);
    server.close();
  });

  it('valida remitente y destinatarios (nada de inyectar órdenes SMTP)', async () => {
    const base: SmtpOptions = { host: '127.0.0.1', port: 1, secure: 'none', from: 'minigit@example.com' };
    await assert.rejects(sendMail({ ...base, from: 'a@b.com>\r\nRCPT TO:<x@y.com' }, mail), /Remitente no válido/);
    await assert.rejects(sendMail(base, { ...mail, to: ['x@y.com>\r\nDATA'] }), /Destinatarios no válidos/);
    await assert.rejects(sendMail(base, { ...mail, to: [] }), /Destinatarios no válidos/);
  });

  it('el notificador no repite avisos, limita por hora y no hace esperar a quien avisa', async () => {
    const sent: string[] = [];
    let now = 0;
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const notifier = new EmailNotifier({
      smtp: { host: 'x', port: 1, secure: 'none', from: 'minigit@example.com' },
      to: ['yo@example.com'],
      link: 'https://minigit.example',
      maxPerHour: 3,
      now: () => now,
      send: async (_smtp, m) => {
        await gate;
        sent.push(m.subject);
      },
    });
    const issue = (commit: string) => ({
      mirror: 'demo' as never,
      branch: 'main' as never,
      status: 'pending' as const,
      commit: commit as never,
      base: null,
      failed: [{ platform: 'dos' as never, label: 'DOS' }],
    });
    await notifier.syncIssue(issue('a'.repeat(40)));
    assert.equal(sent.length, 0, 'no espera al servidor de correo');
    await notifier.syncIssue(issue('a'.repeat(40)));
    for (const c of ['b', 'c', 'd', 'e']) await notifier.syncIssue(issue(c.repeat(40)));
    release();
    await notifier.idle();
    assert.deepEqual(sent, [
      '[Minigit] demo/main: cambio pendiente en DOS',
      '[Minigit] demo/main: cambio pendiente en DOS',
      '[Minigit] demo/main: cambio pendiente en DOS',
      '[Minigit] Demasiados avisos',
    ]);
    now += 61 * 60 * 1000;
    await notifier.incident({ mirror: 'demo' as never, title: 'Algo', detail: 'x' });
    await notifier.idle();
    assert.equal(sent.at(-1), '[Minigit] demo: Algo', 'a la hora siguiente vuelve a avisar');
  });

  it('si el correo falla, se apunta en el registro y no rompe nada', async () => {
    const errors: string[] = [];
    const notifier = new EmailNotifier({
      smtp: { host: 'x', port: 1, secure: 'none', from: 'minigit@example.com' },
      to: ['yo@example.com'],
      link: null,
      send: async () => {
        throw new Error('servidor caído');
      },
      logError: (m) => errors.push(m),
    });
    await notifier.incident({ mirror: 'demo' as never, title: 'Algo', detail: 'x' });
    await notifier.idle();
    assert.match(errors[0] ?? '', /servidor caído/);
  });
});
