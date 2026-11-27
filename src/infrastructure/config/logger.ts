// Registro estructurado de Minigit: una línea por evento, en JSON (para la plataforma de despliegue) o en
// texto (para leerlo en una terminal). Nunca escribe un secreto conocido ni saltos de línea de un dato externo.

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';
export type LogFormat = 'json' | 'text';
export type LogFields = Readonly<Record<string, unknown>>;

export interface Logger {
  debug(msg: string, fields?: LogFields): void;
  info(msg: string, fields?: LogFields): void;
  warn(msg: string, fields?: LogFields): void;
  error(msg: string, fields?: LogFields): void;
}

export interface LoggerOptions {
  readonly format: LogFormat;
  readonly level: LogLevel;
  // Valores que nunca deben salir (tokens). Se consulta en cada línea: pueden cambiar.
  readonly secrets?: () => readonly string[];
  readonly write?: (line: string, level: LogLevel) => void;
  readonly now?: () => Date;
}

const ORDER: Readonly<Record<LogLevel, number>> = { debug: 10, info: 20, warn: 30, error: 40 };
// Controles y secuencias de escape de terminal: un dato externo no puede partir la línea ni pintar la consola.
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/g;

export function createLogger(options: LoggerOptions): Logger {
  const write = options.write ?? ((line, level) => (level === 'error' || level === 'warn' ? process.stderr : process.stdout).write(`${line}\n`));
  const now = options.now ?? (() => new Date());
  const redact = (text: string): string => {
    let out = text;
    for (const secret of options.secrets?.() ?? []) if (secret.length >= 8) out = out.split(secret).join('***');
    return out;
  };
  const clean = (value: unknown): unknown => {
    if (value instanceof Error) return clean(value.stack ?? value.message);
    if (typeof value === 'string') return redact(value).replace(CONTROL, ' ');
    if (Array.isArray(value)) return value.map(clean);
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, clean(v)]));
    return value;
  };
  const emit = (level: LogLevel, msg: string, fields: LogFields = {}): void => {
    if (ORDER[level] < ORDER[options.level]) return;
    const time = now().toISOString();
    const data = clean(fields) as Record<string, unknown>;
    const text = clean(msg) as string;
    if (options.format === 'json') {
      write(JSON.stringify({ time, level, msg: text, ...data }), level);
      return;
    }
    const extra = Object.entries(data)
      .map(([k, v]) => `${k}=${typeof v === 'string' && !/\s/.test(v) ? v : JSON.stringify(v)}`)
      .join(' ');
    write(`${time} ${level.toUpperCase().padEnd(5)} ${text}${extra ? ` ${extra}` : ''}`, level);
  };
  return {
    debug: (msg, fields) => emit('debug', msg, fields),
    info: (msg, fields) => emit('info', msg, fields),
    warn: (msg, fields) => emit('warn', msg, fields),
    error: (msg, fields) => emit('error', msg, fields),
  };
}
