import { existsSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { FetchedBranch, PushRequest, RemoteGit, RemoteTarget } from '../../../application/ports/out/remote-git.ts';
import type { PushOutcome } from '../../../domain/sync-record.ts';
import { commitSha, type BranchName } from '../../../domain/values.ts';
import { bareRepositoryPath } from './bare-path.ts';
import { runGit, type GitRun } from './run-git.ts';

// Lo que este adaptador necesita saber de las credenciales. Lo cumple el registro de conectores,
// pero este adaptador no lo conoce: la raíz de composición los une.
export interface GitCredentials {
  authHeader(platform: string, remote: string): string | null;
  secrets(): readonly string[];
}

export interface GitRemoteOptions {
  readonly reposDir: string;
  readonly credentials: GitCredentials;
  // Tiempo máximo de cada operación git con una plataforma. Por defecto, 10 minutos.
  readonly timeoutMs?: number;
  // Protocolos de transporte permitidos. Por defecto solo https y ssh: nada de rutas locales ni otros transportes.
  readonly allowedProtocols?: readonly string[];
  // Si hay git-lfs. Por defecto se comprueba una vez; las pruebas pueden fijarlo.
  readonly lfs?: boolean;
}

const DEFAULT_TIMEOUT_MS = 10 * 60 * 1000;
const DEFAULT_PROTOCOLS = ['https', 'ssh'];
// Sin interacción: si SSH necesita confirmar el host o una contraseña, falla en lugar de quedarse esperando.
const SSH_COMMAND = 'ssh -o BatchMode=yes -o ConnectTimeout=30';

const REJECTED = /\[rejected\]|non-fast-forward|fetch first|stale info|already exists/;

// Operaciones git entre el repositorio bare de un espejo y una plataforma. Nunca usa --force en la plataforma:
// solo --force-with-lease con el commit esperado, al resolver una divergencia confirmada.
// La cabecera de autenticación viaja en variables de entorno de git: no aparece en la línea de comandos ni en URLs.
export class GitRemote implements RemoteGit {
  readonly #options: GitRemoteOptions;
  // Si está git-lfs (se mira una vez).
  #lfsInstalled: Promise<boolean> | null = null;

  constructor(options: GitRemoteOptions) {
    this.#options = options;
  }

  async push(request: PushRequest): Promise<PushOutcome> {
    const ref = `refs/heads/${request.branch}`;
    // --force-with-lease con el valor esperado explícito: nunca depende de lo que git crea saber del remoto.
    const lease = request.lease === undefined ? [] : [`--force-with-lease=${ref}:${request.lease ?? ''}`];
    // Los archivos de Git LFS van antes que los commits que los nombran, como hace git-lfs en un push normal.
    const lfs = await this.#lfsPush(request, [request.commit]);
    if (lfs) return lfs;
    const run = await this.#git(request, ['push', '--porcelain', ...lease, request.remote, `${request.commit}:${ref}`]);
    return this.#outcome(request, run, (out) => (out.includes('[up to date]') ? 'Ya estaba al día.' : 'Replicado.'));
  }

  async pushTags(target: RemoteTarget): Promise<PushOutcome> {
    const lfs = await this.#lfsPush(target, ['--all']);
    if (lfs) return lfs;
    const run = await this.#git(target, ['push', '--porcelain', target.remote, 'refs/tags/*:refs/tags/*']);
    return this.#outcome(target, run, () => 'Etiquetas copiadas.');
  }

  // Copia exacta de las ramas y etiquetas de la plataforma en el repositorio local (el local es una caché).
  async fetchAll(target: RemoteTarget): Promise<PushOutcome> {
    const run = await this.#git(target, [
      'fetch',
      '--prune',
      target.remote,
      '+refs/heads/*:refs/heads/*',
      '+refs/tags/*:refs/tags/*',
    ]);
    if (run.code !== 0) return this.#outcome(target, run, () => 'Traído.');
    await this.#adoptDefaultBranch(target);
    // Los archivos de Git LFS de toda la historia (si el repositorio no los usa, no trae nada).
    if (await this.#lfsAvailable()) {
      const lfs = await this.#git(target, ['lfs', 'fetch', '--all', this.#lfsRemote(target.remote)]);
      if (lfs.code !== 0) return this.#lfsFailure(target, lfs);
    }
    return this.#outcome(target, run, () => 'Traído.');
  }

  // Trae una rama a refs/minigit/incoming/<plataforma>/<rama>: fuera de las ramas de Minigit, que no cambian.
  async fetchBranch(target: RemoteTarget, branch: BranchName): Promise<FetchedBranch> {
    const incoming = `refs/minigit/incoming/${target.platform}/${branch}`;
    const run = await this.#git(target, ['fetch', '--no-tags', '--no-write-fetch-head', target.remote, `+refs/heads/${branch}:${incoming}`]);
    const outcome = this.#outcome(target, run, () => 'Traído.');
    if (outcome.result !== 'ok') return { outcome, commit: null };
    if ((await this.#usesLfs(target, incoming)) && (await this.#lfsAvailable())) {
      const lfs = await this.#git(target, ['lfs', 'fetch', '--all', this.#lfsRemote(target.remote), incoming]);
      if (lfs.code !== 0) return { outcome: this.#lfsFailure(target, lfs), commit: null };
    }
    const sha = await this.#git(target, ['rev-parse', '--verify', '--quiet', `${incoming}^{commit}`]);
    return { outcome, commit: sha.code === 0 ? commitSha(sha.stdout.trim()) : null };
  }

  // Sin "+": una etiqueta que Minigit ya tiene con otro contenido no se cambia (se informa como rechazada).
  async fetchTags(target: RemoteTarget): Promise<PushOutcome> {
    const run = await this.#git(target, ['fetch', '--no-write-fetch-head', target.remote, 'refs/tags/*:refs/tags/*']);
    return this.#outcome(target, run, () => 'Etiquetas traídas.');
  }

  async listRemoteBranches(target: RemoteTarget): Promise<{ outcome: PushOutcome; branches: ReadonlyMap<string, string> }> {
    const run = await this.#git(target, ['ls-remote', '--heads', target.remote]);
    const outcome = this.#outcome(target, run, () => 'Consultado.');
    const branches = new Map<string, string>();
    if (outcome.result === 'ok') {
      for (const line of run.stdout.split(/\r?\n/)) {
        const [sha, ref] = line.trim().split(/\s+/);
        if (sha && ref?.startsWith('refs/heads/')) branches.set(ref.slice('refs/heads/'.length), sha);
      }
    }
    return { outcome, branches };
  }

  async listRemoteTags(target: RemoteTarget): Promise<{ outcome: PushOutcome; tags: ReadonlyMap<string, string> }> {
    // --refs: sin las líneas "^{}" de las etiquetas anotadas; el valor es el de la referencia.
    const run = await this.#git(target, ['ls-remote', '--tags', '--refs', target.remote]);
    const outcome = this.#outcome(target, run, () => 'Consultado.');
    const tags = new Map<string, string>();
    if (outcome.result === 'ok') {
      for (const line of run.stdout.split(/\r?\n/)) {
        const [sha, ref] = line.trim().split(/\s+/);
        if (sha && ref?.startsWith('refs/tags/')) tags.set(ref.slice('refs/tags/'.length), sha);
      }
    }
    return { outcome, tags };
  }

  async deleteRemoteRef(target: RemoteTarget, ref: string, expected: string): Promise<PushOutcome> {
    const run = await this.#git(target, ['push', '--porcelain', `--force-with-lease=${ref}:${expected}`, target.remote, `:${ref}`]);
    return this.#outcome(target, run, () => 'Borrado.');
  }

  // Sube los archivos de Git LFS que tenga Minigit para lo que se va a enviar. Devuelve un resultado solo si
  // falla (y entonces no se envían los commits: quedarían apuntando a archivos que la plataforma no tiene).
  async #lfsPush(target: RemoteTarget, refs: readonly string[]): Promise<PushOutcome | null> {
    const store = path.join(bareRepositoryPath(this.#options.reposDir, target.mirror), 'lfs', 'objects');
    if (!existsSync(store)) return null;
    if (!(await this.#lfsAvailable())) {
      return { platform: target.platform, result: 'failed', detail: 'Este repositorio usa Git LFS y falta git-lfs en el servidor de Minigit.' };
    }
    const all = refs[0] === '--all';
    const run = await this.#git(target, ['lfs', 'push', ...(all ? ['--all'] : []), this.#lfsRemote(target.remote), ...(all ? [] : refs)]);
    return run.code === 0 ? null : this.#lfsFailure(target, run);
  }

  #lfsFailure(target: RemoteTarget, run: GitRun): PushOutcome {
    return { platform: target.platform, result: 'failed', detail: `Git LFS: ${this.#redact(lastLines(run.stderr || run.stdout))}` };
  }

  // Si la punta trae un .gitattributes que usa Git LFS, o Minigit ya guarda archivos de Git LFS.
  async #usesLfs(target: RemoteTarget, ref: string): Promise<boolean> {
    if (existsSync(path.join(bareRepositoryPath(this.#options.reposDir, target.mirror), 'lfs', 'objects'))) return true;
    const run = await this.#git(target, ['cat-file', '-p', `${ref}:.gitattributes`]);
    return run.code === 0 && /filter=lfs/.test(run.stdout);
  }

  #lfsAvailable(): Promise<boolean> {
    this.#lfsInstalled ??=
      this.#options.lfs !== undefined
        ? Promise.resolve(this.#options.lfs)
        : runGit(['lfs', 'version'], { timeoutMs: 30_000 }).then((r) => r.code === 0);
    return this.#lfsInstalled;
  }

  // git-lfs no entiende rutas locales de Windows como remoto: necesita una URL file://. Solo pasa con remotos
  // locales (pruebas); los de las plataformas son https o ssh.
  #lfsRemote(remote: string): string {
    return /^[A-Za-z]:[\\/]/.test(remote) || remote.startsWith('/') ? pathToFileURL(remote).href : remote;
  }

  // La rama por defecto del repositorio local pasa a ser la de la plataforma de origen.
  async #adoptDefaultBranch(target: RemoteTarget): Promise<void> {
    const run = await this.#git(target, ['ls-remote', '--symref', target.remote, 'HEAD']);
    const ref = /^ref:\s+(refs\/heads\/\S+)\s+HEAD$/m.exec(run.stdout)?.[1];
    if (run.code === 0 && ref) await this.#git(target, ['symbolic-ref', 'HEAD', ref]);
  }

  #git(target: RemoteTarget, args: readonly string[]): Promise<GitRun> {
    const settings: [string, string][] = [
      ['protocol.allow', 'never'],
      ...(this.#options.allowedProtocols ?? DEFAULT_PROTOCOLS).map((p): [string, string] => [`protocol.${p}.allow`, 'always']),
      // Las únicas credenciales son las del conector. Un valor vacío anula los gestores de credenciales
      // del sistema: sin esto, git usaría (o borraría tras un 401) las credenciales guardadas del usuario.
      ['credential.helper', ''],
      ['credential.interactive', 'never'],
      ['core.askPass', ''],
      // Git LFS: sin comprobar bloqueos de archivos (Minigit no los usa) y sin abortar por un archivo que
      // Minigit nunca recibió (se replica lo que hay, como haría git).
      ['lfs.locksverify', 'false'],
      ['lfs.allowincompletepush', 'true'],
    ];
    const header = this.#options.credentials.authHeader(target.platform, target.remote);
    if (header) settings.push([`http.${new URL(target.remote).origin}/.extraheader`, `Authorization: ${header}`]);

    const env: NodeJS.ProcessEnv = {
      GIT_TERMINAL_PROMPT: '0',
      GIT_PROTOCOL_FROM_USER: '0',
      // Sin programas que pidan la contraseña en una ventana (askpass) ni ventanas del gestor de Windows.
      GIT_ASKPASS: '',
      SSH_ASKPASS: '',
      GCM_INTERACTIVE: 'never',
      GIT_SSH_COMMAND: process.env['GIT_SSH_COMMAND'] || SSH_COMMAND,
      GIT_CONFIG_COUNT: String(settings.length),
    };
    settings.forEach(([key, value], i) => {
      env[`GIT_CONFIG_KEY_${i}`] = key;
      env[`GIT_CONFIG_VALUE_${i}`] = value;
    });
    return runGit(args, {
      cwd: bareRepositoryPath(this.#options.reposDir, target.mirror),
      env,
      timeoutMs: this.#options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    });
  }

  #outcome(target: RemoteTarget, run: GitRun, okDetail: (output: string) => string): PushOutcome {
    const output = `${run.stdout}\n${run.stderr}`;
    if (run.code === 0) return { platform: target.platform, result: 'ok', detail: okDetail(output) };
    return {
      platform: target.platform,
      result: REJECTED.test(output) ? 'rejected' : 'failed',
      detail: this.#redact(lastLines(run.stderr || run.stdout)),
    };
  }

  // Oculta tokens y rutas internas del servidor en los mensajes que llegan al usuario.
  #redact(text: string): string {
    let out = text;
    const dir = this.#options.reposDir;
    for (const form of new Set([dir, dir.replaceAll('\\', '/')])) {
      if (form) out = out.split(form).join('<minigit>');
    }
    for (const secret of this.#options.credentials.secrets()) {
      if (secret) out = out.split(secret).join('***');
    }
    return out;
  }
}

function lastLines(text: string, count = 4): string {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  return lines.slice(-count).join('\n') || 'git falló sin dar detalles.';
}
