import { randomBytes } from 'node:crypto';
import { connect as netConnect, type Socket } from 'node:net';
import { connect as tlsConnect, type TLSSocket } from 'node:tls';

export interface SmtpOptions {
  readonly host: string;
  readonly port: number;
  // tls: cifrado desde el principio (465). starttls: se cifra tras saludar (587). none: sin cifrar (solo local).
  readonly secure: 'tls' | 'starttls' | 'none';
  readonly user?: string | undefined;
  readonly password?: string | undefined;
  readonly from: string;
  // Certificado de una autoridad propia, para servidores con certificado privado.
  readonly ca?: string | undefined;
  readonly timeoutMs?: number;
}

export interface Mail {
  readonly to: readonly string[];
  readonly subject: string;
  readonly text: string;
}

const ADDRESS = /^[^\s@<>()",;:\\[\]]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;
const LOCAL = /^(localhost|127(?:\.\d+){3}|::1)$/i;

export function validAddress(address: string): boolean {
  return ADDRESS.test(address) && address.length <= 254;
}

// Envía un correo de texto por SMTP, con los módulos de Node (sin dependencias).
// - Cifrado: TLS directo o STARTTLS, verificando el certificado. Sin cifrar solo hacia el propio equipo.
// - Las direcciones se validan y el asunto y el cuerpo van codificados (RFC 2047 y base64): un texto que
//   venga de fuera (un nombre de rama, por ejemplo) no puede añadir cabeceras ni cortar el mensaje.
export async function sendMail(options: SmtpOptions, mail: Mail): Promise<void> {
  if (!validAddress(options.from)) throw new Error(`Remitente no válido: ${options.from}`);
  if (mail.to.length === 0 || !mail.to.every(validAddress)) throw new Error('Destinatarios no válidos.');
  if (options.secure === 'none' && options.user && !LOCAL.test(options.host)) {
    throw new Error('No se envía la contraseña SMTP sin cifrar a otro equipo: usa SMTP_SECURE=starttls o tls.');
  }
  const session = await SmtpSession.open(options);
  try {
    await session.expect(220);
    let caps = await session.ehlo();
    if (options.secure === 'starttls') {
      if (!caps.some((c) => c.toUpperCase() === 'STARTTLS')) throw new Error('El servidor SMTP no ofrece STARTTLS.');
      await session.command('STARTTLS', 220);
      await session.upgrade(options);
      caps = await session.ehlo();
    }
    if (options.user) await session.authenticate(caps, options.user, options.password ?? '');
    await session.command(`MAIL FROM:<${options.from}>`, 250);
    for (const to of mail.to) await session.command(`RCPT TO:<${to}>`, 250, 251);
    await session.command('DATA', 354);
    await session.command(`${message(options.from, mail)}\r\n.`, 250);
    await session.command('QUIT', 221).catch(() => undefined);
  } finally {
    session.close();
  }
}

function message(from: string, mail: Mail): string {
  const body = Buffer.from(mail.text.replace(/\r?\n/g, '\r\n'), 'utf8').toString('base64').replace(/.{1,76}/g, '$&\r\n');
  return [
    `From: Minigit <${from}>`,
    `To: ${mail.to.join(', ')}`,
    `Subject: =?UTF-8?B?${Buffer.from(mail.subject.replace(/[\r\n]+/g, ' '), 'utf8').toString('base64')}?=`,
    `Date: ${new Date().toUTCString().replace('GMT', '+0000')}`,
    `Message-ID: <${randomBytes(12).toString('hex')}@minigit>`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    body.trimEnd(),
  ].join('\r\n');
}

// Diálogo SMTP sobre una conexión: lee respuestas (de una o varias líneas) y envía órdenes.
class SmtpSession {
  #socket: Socket | TLSSocket;
  #buffer = '';
  #waiting: { resolve: (reply: { code: number; lines: string[] }) => void; reject: (error: Error) => void } | null = null;
  #lines: string[] = [];
  #error: Error | null = null;
  readonly #timeoutMs: number;

  private constructor(socket: Socket | TLSSocket, timeoutMs: number) {
    this.#socket = socket;
    this.#timeoutMs = timeoutMs;
    this.#listen();
  }

  static open(options: SmtpOptions): Promise<SmtpSession> {
    const timeoutMs = options.timeoutMs ?? 20_000;
    return new Promise((resolve, reject) => {
      const socket =
        options.secure === 'tls'
          ? tlsConnect({ host: options.host, port: options.port, servername: options.host, ...(options.ca ? { ca: options.ca } : {}) })
          : netConnect({ host: options.host, port: options.port });
      const ready = options.secure === 'tls' ? 'secureConnect' : 'connect';
      const timer = setTimeout(() => {
        socket.destroy();
        reject(new Error(`El servidor SMTP ${options.host}:${options.port} no responde.`));
      }, timeoutMs);
      socket.once(ready, () => {
        clearTimeout(timer);
        resolve(new SmtpSession(socket, timeoutMs));
      });
      socket.once('error', (error) => {
        clearTimeout(timer);
        reject(new Error(`No se pudo conectar con el servidor SMTP: ${error.message}`));
      });
    });
  }

  #listen(): void {
    this.#socket.setEncoding('utf8');
    this.#socket.on('data', (chunk: string) => {
      this.#buffer += chunk;
      let index: number;
      while ((index = this.#buffer.indexOf('\n')) !== -1) {
        const line = this.#buffer.slice(0, index).replace(/\r$/, '');
        this.#buffer = this.#buffer.slice(index + 1);
        this.#lines.push(line);
        // Última línea de la respuesta: "250 ..." (con espacio); las intermedias llevan "250-...".
        if (/^\d{3}(?: |$)/.test(line)) {
          const lines = this.#lines;
          this.#lines = [];
          const waiting = this.#waiting;
          this.#waiting = null;
          waiting?.resolve({ code: Number(line.slice(0, 3)), lines: lines.map((l) => l.slice(4)) });
        }
      }
    });
    const fail = (error: Error) => {
      this.#error = error;
      this.#waiting?.reject(error);
      this.#waiting = null;
    };
    this.#socket.on('error', (error) => fail(new Error(`Conexión SMTP: ${error.message}`)));
    this.#socket.on('close', () => fail(new Error('El servidor SMTP cerró la conexión.')));
  }

  #reply(): Promise<{ code: number; lines: string[] }> {
    if (this.#error) return Promise.reject(this.#error);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#waiting = null;
        reject(new Error('El servidor SMTP tarda demasiado en responder.'));
      }, this.#timeoutMs);
      this.#waiting = {
        resolve: (reply) => {
          clearTimeout(timer);
          resolve(reply);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      };
    });
  }

  async expect(...codes: number[]): Promise<string[]> {
    const reply = await this.#reply();
    if (!codes.includes(reply.code)) throw new Error(`El servidor SMTP respondió ${reply.code}: ${reply.lines.join(' ').slice(0, 200)}`);
    return reply.lines;
  }

  command(line: string, ...codes: number[]): Promise<string[]> {
    const reply = this.expect(...codes);
    this.#socket.write(`${line}\r\n`);
    return reply;
  }

  async ehlo(): Promise<string[]> {
    const lines = await this.command('EHLO minigit', 250);
    return lines.slice(1);
  }

  async authenticate(caps: string[], user: string, password: string): Promise<void> {
    const auth = caps.find((c) => /^AUTH\b/i.test(c))?.toUpperCase() ?? '';
    if (/\bPLAIN\b/.test(auth)) {
      await this.command(`AUTH PLAIN ${Buffer.from(`\0${user}\0${password}`, 'utf8').toString('base64')}`, 235);
      return;
    }
    if (/\bLOGIN\b/.test(auth)) {
      await this.command('AUTH LOGIN', 334);
      await this.command(Buffer.from(user, 'utf8').toString('base64'), 334);
      await this.command(Buffer.from(password, 'utf8').toString('base64'), 235);
      return;
    }
    throw new Error('El servidor SMTP no admite AUTH PLAIN ni AUTH LOGIN.');
  }

  upgrade(options: SmtpOptions): Promise<void> {
    return new Promise((resolve, reject) => {
      this.#socket.removeAllListeners('data');
      this.#socket.removeAllListeners('error');
      this.#socket.removeAllListeners('close');
      const secure = tlsConnect({ socket: this.#socket, servername: options.host, ...(options.ca ? { ca: options.ca } : {}) });
      secure.once('secureConnect', () => {
        this.#socket = secure;
        this.#buffer = '';
        this.#listen();
        resolve();
      });
      secure.once('error', (error) => reject(new Error(`No se pudo cifrar la conexión SMTP: ${error.message}`)));
    });
  }

  close(): void {
    this.#socket.destroy();
  }
}
