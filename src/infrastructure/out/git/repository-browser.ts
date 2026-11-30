import { createReadStream, existsSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import type { CommitSummary } from '../../../application/ports/out/local-repositories.ts';
import type {
  BlobContent,
  ChangedFile,
  CommitDetail,
  RawFile,
  RefSummary,
  RepositoryBrowser,
  TreeEntry,
} from '../../../application/ports/out/repository-browser.ts';
import { commitSha, plainText, type CommitSha, type MirrorName } from '../../../domain/values.ts';
import { bareRepositoryPath } from './bare-path.ts';
import { runGit, runGitBytes, streamGit } from './run-git.ts';

// Separadores que no aparecen en los datos que da git: unidad (campo) y registro.
const US = '\x1f';
const RS = '\x1e';
const LFS_POINTER = /^version https:\/\/git-lfs\.[^\n]+\noid sha256:([0-9a-f]{64})\nsize (\d+)\n?/;
const SHA = /^[0-9a-f]{4,40}$/;

// Lectura del repositorio bare de un espejo con git. Las rutas y los commits llegan ya validados; aun así,
// todo se pasa como argumento separado (nunca por un shell) y las rutas siempre detrás de "--" o tras ":".
export class GitRepositoryBrowser implements RepositoryBrowser {
  readonly #reposDir: string;

  constructor(reposDir: string) {
    this.#reposDir = reposDir;
  }

  #cwd(name: MirrorName): string {
    return bareRepositoryPath(this.#reposDir, name);
  }

  async refs(name: MirrorName): Promise<RefSummary[]> {
    const format = ['%(refname)', '%(objecttype)', '%(objectname)', '%(*objectname)', '%(creatordate:iso-strict)', '%(subject)', '%(authorname)%(taggername)'].join(US);
    const run = await runGit(['for-each-ref', '--sort=-creatordate', `--format=${format}${RS}`, 'refs/heads', 'refs/tags'], { cwd: this.#cwd(name) });
    if (run.code !== 0) return [];
    const out: RefSummary[] = [];
    for (const record of run.stdout.split(RS)) {
      const [ref = '', type, object = '', peeled = '', date = '', subject = '', author = ''] = record.trim().split(US);
      if (!ref) continue;
      const branch = ref.startsWith('refs/heads/');
      // Una etiqueta anotada apunta a su objeto etiqueta: interesa el commit al que lleva.
      const target = type === 'tag' ? peeled : object;
      if (!SHA.test(target) || (type !== 'commit' && type !== 'tag')) continue;
      out.push({
        name: ref.slice(branch ? 'refs/heads/'.length : 'refs/tags/'.length),
        kind: branch ? 'branch' : 'tag',
        commit: commitSha(target),
        date,
        subject: plainText(subject, 200),
        author: plainText(author, 100),
      });
    }
    return out;
  }

  async resolve(name: MirrorName, ref: string): Promise<CommitSha | null> {
    // Primero como rama y como etiqueta, con su nombre completo: así un nombre nunca se confunde con otra cosa.
    const candidates = [`refs/heads/${ref}`, `refs/tags/${ref}`, ...(SHA.test(ref) ? [ref] : [])];
    for (const candidate of candidates) {
      const run = await runGit(['rev-parse', '--verify', '--quiet', '--end-of-options', `${candidate}^{commit}`], { cwd: this.#cwd(name) });
      if (run.code === 0) return commitSha(run.stdout.trim());
    }
    return null;
  }

  async log(name: MirrorName, commit: CommitSha, options: { skip: number; limit: number; path: string }): Promise<{ commits: CommitSummary[]; more: boolean }> {
    const run = await runGit(
      ['log', `--format=%H${US}%an${US}%aI${US}%s${RS}`, `--skip=${options.skip}`, `--max-count=${options.limit + 1}`, commit, '--', ...(options.path ? [options.path] : [])],
      { cwd: this.#cwd(name) },
    );
    if (run.code !== 0) return { commits: [], more: false };
    const commits = run.stdout
      .split(RS)
      .map((r) => r.trim())
      .filter(Boolean)
      .map((r) => {
        const [sha = '', author = '', date = '', subject = ''] = r.split(US);
        return { sha: commitSha(sha), author: plainText(author, 100), date, subject: plainText(subject, 300) };
      });
    return { commits: commits.slice(0, options.limit), more: commits.length > options.limit };
  }

  async commit(name: MirrorName, sha: CommitSha, patchLimit: number): Promise<CommitDetail | null> {
    const cwd = this.#cwd(name);
    const meta = await runGit(['log', '-1', `--format=%H${US}%P${US}%an${US}%ae${US}%aI${US}%cn${US}%cI${US}%B`, sha, '--'], { cwd });
    if (meta.code !== 0 || !meta.stdout.trim()) return null;
    const [full = '', parents = '', author = '', email = '', date = '', committer = '', committedAt = '', ...body] = meta.stdout.split(US);
    const parentList = parents.split(' ').filter(Boolean).map(commitSha);
    // Respecto al primer padre (en un commit de fusión, lo que trae la rama fusionada); el primero, contra nada.
    const range = parentList[0] ? [parentList[0], sha] : ['--root', sha];
    const tool = parentList[0] ? 'diff' : 'diff-tree';
    const common = ['-M', '--no-color', '--no-ext-diff', '--no-textconv'];
    const numstat = await runGit([tool, ...common, '-r', '--numstat', '-z', ...(tool === 'diff-tree' ? ['--no-commit-id'] : []), ...range], { cwd });
    const status = await runGit([tool, ...common, '-r', '--name-status', '-z', ...(tool === 'diff-tree' ? ['--no-commit-id'] : []), ...range], { cwd });
    const patch = await runGitBytes([tool, ...common, '-r', '-p', ...(tool === 'diff-tree' ? ['--no-commit-id'] : []), ...range], { cwd, limit: patchLimit });
    return {
      info: {
        sha: commitSha(full),
        parents: parentList,
        author: plainText(author, 100),
        email: plainText(email, 200),
        date,
        committer: plainText(committer, 100),
        committedAt,
        message: plainText(body.join(US).trimEnd(), 20_000),
      },
      files: changedFiles(numstat.stdout, status.stdout),
      patch: patch.data.toString('utf8'),
      truncated: patch.truncated,
    };
  }

  async tree(name: MirrorName, commit: CommitSha, dir: string): Promise<TreeEntry[] | null> {
    const run = await runGit(['ls-tree', '-z', '-l', dir ? `${commit}:${dir}` : commit], { cwd: this.#cwd(name) });
    if (run.code !== 0) return null;
    const entries: TreeEntry[] = [];
    for (const line of run.stdout.split('\0')) {
      const tab = line.indexOf('\t');
      if (tab < 0) continue;
      const [mode = '', type = '', , size = ''] = line.slice(0, tab).split(/\s+/);
      const entryName = line.slice(tab + 1);
      const kind = mode === '120000' ? 'symlink' : type === 'tree' ? 'tree' : type === 'commit' ? 'submodule' : 'blob';
      entries.push({ name: entryName, path: dir ? `${dir}/${entryName}` : entryName, type: kind, size: kind === 'blob' || kind === 'symlink' ? Number(size) : null });
    }
    // Primero las carpetas, luego los archivos; cada grupo por nombre.
    const rank = (e: TreeEntry) => (e.type === 'tree' ? 0 : 1);
    return entries.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
  }

  async blob(name: MirrorName, commit: CommitSha, file: string, limit: number): Promise<BlobContent | null> {
    const cwd = this.#cwd(name);
    const spec = `${commit}:${file}`;
    const type = await runGit(['cat-file', '-t', spec], { cwd });
    if (type.code !== 0 || type.stdout.trim() !== 'blob') return null;
    const size = Number((await runGit(['cat-file', '-s', spec], { cwd })).stdout.trim());
    const read = await runGitBytes(['cat-file', 'blob', spec], { cwd, limit });
    const head = read.data.subarray(0, 8000);
    const binary = head.includes(0);
    const text = binary ? null : read.data.toString('utf8');
    const pointer = text && size < 1024 ? LFS_POINTER.exec(text) : null;
    const lfs = pointer ? { oid: pointer[1]!, size: Number(pointer[2]), present: existsSync(this.#lfsPath(name, pointer[1]!)) } : null;
    return { size, binary, text, truncated: read.truncated, lfs };
  }

  async raw(name: MirrorName, commit: CommitSha, file: string): Promise<RawFile | null> {
    const blob = await this.blob(name, commit, file, 1024);
    if (!blob) return null;
    if (blob.lfs?.present) {
      const object = this.#lfsPath(name, blob.lfs.oid);
      return { size: (await stat(object)).size, data: createReadStream(object) };
    }
    return { size: blob.size, data: streamGit(['cat-file', 'blob', `${commit}:${file}`], { cwd: this.#cwd(name) }) };
  }

  #lfsPath(name: MirrorName, oid: string): string {
    return path.join(this.#cwd(name), 'lfs', 'objects', oid.slice(0, 2), oid.slice(2, 4), oid);
  }
}

// Une --numstat -z (líneas añadidas y quitadas) y --name-status -z (qué le pasó a cada archivo).
function changedFiles(numstat: string, nameStatus: string): ChangedFile[] {
  const counts: { add: number | null; del: number | null }[] = [];
  const parts = numstat.split('\0');
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i]!;
    if (!p) continue;
    const [add = '', del = '', rest = ''] = p.split('\t');
    counts.push({ add: add === '-' ? null : Number(add), del: del === '-' ? null : Number(del) });
    // En un renombrado, la ruta va vacía y siguen la antigua y la nueva.
    if (rest === '') i += 2;
  }
  const files: ChangedFile[] = [];
  const status = nameStatus.split('\0');
  for (let i = 0; i < status.length; ) {
    const code = status[i++];
    if (!code) continue;
    const letter = code[0] as ChangedFile['status'];
    const renamed = letter === 'R' || letter === 'C';
    const oldPath = renamed ? (status[i++] ?? '') : null;
    const filePath = status[i++] ?? '';
    const c = counts[files.length] ?? { add: null, del: null };
    files.push({ path: plainText(filePath, 4096), oldPath: oldPath === null ? null : plainText(oldPath, 4096), status: letter, additions: c.add, deletions: c.del });
  }
  return files;
}
