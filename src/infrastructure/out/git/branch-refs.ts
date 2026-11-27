import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';

const SHA = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;

// Ramas de un repositorio bare leídas directamente de disco, sin lanzar git: los refs sueltos
// (refs/heads/...) y los empaquetados (packed-refs). Un ref suelto manda sobre el empaquetado.
// git escribe ambos de forma atómica (escribe aparte y renombra), así que nunca se lee uno a medias.
export async function readBranchRefs(gitDir: string): Promise<Map<string, string>> {
  const refs = new Map<string, string>();

  let packed = '';
  try {
    packed = await readFile(path.join(gitDir, 'packed-refs'), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  for (const line of packed.split(/\r?\n/)) {
    if (!line || line.startsWith('#') || line.startsWith('^')) continue;
    const [sha = '', ref = ''] = line.split(' ');
    if (SHA.test(sha) && ref.startsWith('refs/heads/')) refs.set(ref.slice('refs/heads/'.length), sha);
  }

  const headsDir = path.join(gitDir, 'refs', 'heads');
  let entries: string[] = [];
  try {
    entries = await readdir(headsDir, { recursive: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  for (const entry of entries) {
    if (entry.endsWith('.lock')) continue;
    let content: string;
    try {
      content = (await readFile(path.join(headsDir, entry), 'utf8')).trim();
    } catch {
      continue; // una carpeta, o un ref que acaba de desaparecer
    }
    if (SHA.test(content)) refs.set(entry.split(path.sep).join('/'), content);
  }
  return refs;
}
