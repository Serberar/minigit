import { appendFileSync, mkdirSync, renameSync, statSync } from 'node:fs';
import path from 'node:path';

// Registro en un archivo (la app de escritorio no tiene consola). Al pasar de `maxBytes` se guarda como .1
// (sustituyendo al anterior) y se empieza otro: nunca ocupa más de dos veces ese tamaño.
export function fileLogWriter(file: string, maxBytes = 5 * 1024 * 1024): (line: string) => void {
  mkdirSync(path.dirname(file), { recursive: true });
  let size = (() => {
    try {
      return statSync(file).size;
    } catch {
      return 0;
    }
  })();
  return (line) => {
    const text = `${line}\n`;
    try {
      if (size + Buffer.byteLength(text) > maxBytes && size > 0) {
        renameSync(file, `${file}.1`);
        size = 0;
      }
      appendFileSync(file, text);
      size += Buffer.byteLength(text);
    } catch {
      // Sin poder escribir el registro, la app sigue: no hay a quién decírselo.
    }
  };
}
