import { createHash } from 'node:crypto';
import { mkdir, realpath, rm, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import type { FolderIdentity, GitIdentity, LocalIdentityStore } from '../../../application/ports/out/local-identity.ts';
import { runGit } from './run-git.ts';

export interface GitLocalIdentityOptions {
  // Carpeta del usuario (donde van los archivos de identidad por carpeta). Por defecto, la del sistema.
  readonly home?: string;
  // Configuración global de git. Por defecto, la que use git (--global).
  readonly gitConfig?: string;
}

const MANAGED_PREFIX = '.gitconfig-minigit-';
const slash = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '');

// Identidades de git: global, por carpeta (con includeIf) y por proyecto.
export class GitLocalIdentity implements LocalIdentityStore {
  readonly #home: string;
  readonly #env: NodeJS.ProcessEnv | undefined;

  constructor(options: GitLocalIdentityOptions = {}) {
    this.#home = options.home ?? homedir();
    this.#env = options.gitConfig ? { GIT_CONFIG_GLOBAL: options.gitConfig } : undefined;
  }

  async globalIdentity(): Promise<GitIdentity> {
    return { name: await this.#get(['--global', 'user.name']), email: await this.#get(['--global', 'user.email']) };
  }

  async setGlobalIdentity(identity: GitIdentity): Promise<void> {
    await this.#set(['--global'], identity);
  }

  async folderIdentities(): Promise<FolderIdentity[]> {
    const r = await this.#git(['config', '--global', '-z', '--get-regexp', '^includeif\\.gitdir/i:.*\\.path$']);
    const out: FolderIdentity[] = [];
    for (const item of r.stdout.split('\0').filter(Boolean)) {
      const nl = item.indexOf('\n');
      const key = item.slice(0, nl);
      const file = item.slice(nl + 1);
      if (!path.basename(file).startsWith(MANAGED_PREFIX)) continue;
      const folder = key.slice('includeif.gitdir/i:'.length, -'.path'.length).replace(/\/$/, '');
      out.push({ folder, name: await this.#get(['--file', file, 'user.name']), email: await this.#get(['--file', file, 'user.email']) });
    }
    return out.sort((a, b) => a.folder.localeCompare(b.folder));
  }

  async setFolderIdentity(folder: string, identity: GitIdentity): Promise<void> {
    const info = await stat(folder).catch(() => null);
    if (!info?.isDirectory()) throw new Error(`No existe la carpeta ${folder}.`);
    // La ruta real (en Windows, sin nombres cortos): es la que git compara.
    const dir = slash(await realpath(folder));
    const file = this.#folderFile(dir);
    await mkdir(this.#home, { recursive: true });
    await this.#set(['--file', file], identity);
    await this.#ok(['config', '--global', '--replace-all', this.#folderKey(dir), slash(file)]);
  }

  async removeFolderIdentity(folder: string): Promise<void> {
    const dir = slash(await realpath(folder).catch(() => folder));
    const rule = (await this.folderIdentities()).find((f) => f.folder.toLowerCase() === dir.toLowerCase());
    if (!rule) throw new Error(`No hay una identidad para ${folder}.`);
    await this.#ok(['config', '--global', '--unset-all', this.#folderKey(rule.folder)]);
    await rm(this.#folderFile(rule.folder), { force: true });
  }

  async projectIdentity(dir: string): Promise<GitIdentity> {
    return { name: await this.#get(['-C', dir, '--local', 'user.name'], true), email: await this.#get(['-C', dir, '--local', 'user.email'], true) };
  }

  async setProjectIdentity(dir: string, identity: GitIdentity): Promise<void> {
    await this.#set(['--local'], identity, dir);
  }

  #folderKey(dir: string): string {
    return `includeIf.gitdir/i:${dir}/.path`;
  }

  #folderFile(dir: string): string {
    const id = createHash('sha256').update(dir.toLowerCase()).digest('hex').slice(0, 12);
    return path.join(this.#home, `${MANAGED_PREFIX}${id}`);
  }

  #git(args: string[]) {
    return runGit(args, this.#env ? { env: this.#env } : {});
  }

  async #ok(args: string[]): Promise<void> {
    const r = await this.#git(args);
    if (r.code !== 0) throw new Error(r.stderr.trim() || `git ${args[0]} falló.`);
  }

  // Un valor de configuración; vacío si no está. Con -C, el primer argumento es la carpeta.
  async #get(args: string[], scoped = false): Promise<string> {
    const full = scoped ? [args[0]!, args[1]!, 'config', ...args.slice(2)] : ['config', ...args];
    const r = await this.#git(full);
    return r.code === 0 ? r.stdout.trim() : '';
  }

  async #set(scope: string[], identity: GitIdentity, dir?: string): Promise<void> {
    const prefix = dir ? ['-C', dir, 'config', ...scope] : ['config', ...scope];
    for (const [key, value] of [['user.name', identity.name], ['user.email', identity.email]] as const) {
      if (value) await this.#ok([...prefix, key, value]);
      else {
        const r = await this.#git([...prefix, '--unset-all', key]);
        // 5: no estaba.
        if (r.code !== 0 && r.code !== 5) throw new Error(r.stderr.trim() || 'git config falló.');
      }
    }
  }
}
