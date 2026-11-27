import type { SyncResultView, TagsResultView } from '../../../application/ports/in/minigit.ts';

export interface RefUpdate {
  readonly branch: string;
  readonly commit: string;
}

export interface PostReceive {
  readonly branches: readonly RefUpdate[];
  // Se ha creado o movido alguna etiqueta.
  readonly tags: boolean;
}

export type ReceiveReport =
  | { readonly ok: SyncResultView }
  | { readonly tags: TagsResultView }
  | { readonly branch: string; readonly error: string };

const ZERO = /^0+$/;
const short = (sha: string | null): string => (sha ? sha.slice(0, 7) : 'ninguno todavía');

// Traduce la entrada del hook post-receive de git ("<viejo> <nuevo> <ref>" por línea).
// Los borrados se ignoran: el repositorio de Minigit no los admite.
export function parsePostReceive(body: string): PostReceive {
  const branches: RefUpdate[] = [];
  let tags = false;
  for (const line of body.split(/\r?\n/)) {
    const [, next, ref] = line.trim().split(/\s+/);
    if (!next || !ref || ZERO.test(next)) continue;
    if (ref.startsWith('refs/heads/')) branches.push({ branch: ref.slice('refs/heads/'.length), commit: next });
    else if (ref.startsWith('refs/tags/')) tags = true;
  }
  return { branches, tags };
}

// Texto que el usuario ve en la salida de su `git push` (git lo antepone con "remote:").
export function formatReceiveReport(reports: readonly ReceiveReport[]): string {
  if (reports.length === 0) return 'Minigit: no hay nada que replicar.\n';
  const lines: string[] = [];
  for (const report of reports) {
    if ('error' in report) {
      lines.push(`Minigit: ${report.branch}: ${report.error}`);
      continue;
    }
    if ('tags' in report) {
      lines.push('Minigit: etiquetas');
      for (const o of report.tags.outcomes) lines.push(`  ${o.label}: ${state(o.result)}${detail(o)}`);
      continue;
    }
    const r = report.ok;
    if (r.skipped) {
      lines.push(`Minigit: ${r.branch} -> ${short(r.commit)} ya estaba sincronizado en todas las plataformas.`);
      continue;
    }
    lines.push(`Minigit: ${r.branch} -> ${short(r.commit)}`);
    for (const o of r.outcomes) lines.push(`  ${o.label}: ${state(o.result)}${detail(o)}`);
    if (r.status === 'in_sync') {
      lines.push('  Sincronizado en todas las plataformas.');
    } else if (r.status === 'diverged') {
      lines.push(`  Divergencia: la plataforma rechazada tiene commits que Minigit no tiene. Referencia común: ${short(r.base)}.`);
      lines.push('  No se ha sobrescrito nada. Decide tú cómo resolverla y vuelve a hacer push.');
    } else {
      lines.push(`  Cambio pendiente. Referencia común: ${short(r.base)}.`);
      lines.push('  Reinténtalo desde Minigit o vuelve al commit de referencia y rehaz el cambio.');
    }
  }
  return lines.join('\n') + '\n';
}

function state(result: string): string {
  return result === 'ok' ? 'ok' : result === 'rejected' ? 'rechazado' : 'falló';
}

function detail(o: { result: string; detail: string }): string {
  return o.result === 'ok' ? '' : `: ${o.detail.replace(/\s*\n\s*/g, ' | ')}`;
}
