import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import type { FolderIdentity, GitIdentity, LocalIdentityStore, SshKey, SshTest } from '../../../application/ports/out/local-identity.ts';
import { runGit } from './run-git.ts';

export interface GitLocalIdentityOptions {
  // Carpeta del usuario (donde van los archivos de identidad por carpeta). Por defecto, la del sistema.
  readonly home?: string;
  // Carpeta de SSH. Por defecto, <home>/.ssh.
  readonly sshDir?: string;
  // Configuración global de git. Por defecto, la que use git (--global).
  readonly gitConfig?: string;
}

const BEGIN = '# >>> minigit >>>';
const END = '# <<< minigit <<<';
const MANAGED_PREFIX = '.gitconfig-minigit-';
const slash = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '');

interface Entry {
  alias: string;
  host: string;
  port: string | null;
  keyFile: string;
}

// Identidades de git (global, por carpeta con includeIf y por proyecto) y claves SSH con un alias por cuenta
// en un bloque propio de ~/.ssh/config, sin tocar lo demás del archivo (antes de cambiarlo se guarda una copia).
export class GitLocalIdentity implements LocalIdentityStore {
  readonly #home: string;
  readonly #sshDir: string;
  readonly #env: NodeJS.ProcessEnv | undefined;

  constructor(options: GitLocalIdentityOptions = {}) {
    this.#home = options.home ?? homedir();
    this.#sshDir = options.sshDir ?? path.join(this.#home, '.ssh');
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

  async sshKeys(): Promise<SshKey[]> {
    const entries = this.#parse(await this.#readConfig()).entries;
    return Promise.all(
      entries.map(async (e) => ({
        alias: e.alias,
        host: e.port ? `${e.host}:${e.port}` : e.host,
        keyFile: e.keyFile,
        publicKey: await readFile(`${e.keyFile}.pub`, 'utf8').then((t) => t.trim(), () => null),
      })),
    );
  }

  async createSshKey(alias: string, host: string, comment: string): Promise<SshKey> {
    const config = await this.#readConfig();
    const parsed = this.#parse(config);
    if (parsed.entries.some((e) => e.alias === alias) || parsed.otherHosts.has(alias.toLowerCase())) throw new Error(`Ya hay un alias ${alias} en la configuración de SSH.`);
    const keyFile = slash(path.join(this.#sshDir, `id_ed25519_minigit_${alias}`));
    if (existsSync(keyFile)) throw new Error(`Ya existe el archivo de clave ${keyFile}.`);
    await mkdir(this.#sshDir, { recursive: true, mode: 0o700 });
    await new Promise<void>((resolve, reject) =>
      execFile('ssh-keygen', ['-q', '-t', 'ed25519', '-C', comment, '-f', keyFile, '-N', ''], { timeout: 30_000, windowsHide: true }, (error, _out, err) =>
        error ? reject(new Error(`No se pudo crear la clave: ${String(err || error.message).trim()}`)) : resolve(),
      ),
    );
    const [hostname, port = null] = host.split(':');
    await this.#writeConfig(config, [...parsed.entries, { alias, host: hostname!, port, keyFile }]);
    return (await this.sshKeys()).find((k) => k.alias === alias)!;
  }

  async removeSshKey(alias: string): Promise<void> {
    const config = await this.#readConfig();
    const { entries } = this.#parse(config);
    if (!entries.some((e) => e.alias === alias)) throw new Error(`No hay una clave con el alias ${alias}.`);
    await this.#writeConfig(config, entries.filter((e) => e.alias !== alias));
  }

  async testSshKey(alias: string): Promise<SshTest> {
    if (!(await this.sshKeys()).some((k) => k.alias === alias)) throw new Error(`No hay una clave con el alias ${alias}.`);
    const args = ['-F', this.#configFile(), '-T', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=accept-new', '-o', 'ConnectTimeout=8', `git@${alias}`];
    return new Promise((resolve) =>
      execFile('ssh', args, { timeout: 20_000, windowsHide: true }, (error, stdout, stderr) => {
        const message = `${stderr}\n${stdout}`.replace(/\s+/g, ' ').trim().slice(0, 300);
        // Las forjas no dan shell: responden con un saludo (y alguna sale con código 1).
        const ok = /successfully authenticated|welcome to/i.test(message);
        resolve({ ok, message: message || (error ? error.message : 'Sin respuesta.') });
      }),
    );
  }

  #configFile(): string {
    return path.join(this.#sshDir, 'config');
  }

  async #readConfig(): Promise<string> {
    return readFile(this.#configFile(), 'utf8').catch(() => '');
  }

  // Las entradas del bloque de Minigit y los alias que hay fuera de él.
  #parse(config: string): { entries: Entry[]; otherHosts: Set<string> } {
    const entries: Entry[] = [];
    const otherHosts = new Set<string>();
    let inside = false;
    for (const raw of config.split(/\r?\n/)) {
      const line = raw.trim();
      if (line === BEGIN) inside = true;
      else if (line === END) inside = false;
      else {
        const m = /^(\S+)\s+(.+)$/.exec(line);
        if (!m || line.startsWith('#')) continue;
        const key = m[1]!.toLowerCase();
        const value = m[2]!.replace(/^"(.*)"$/, '$1');
        if (!inside) {
          if (key === 'host') for (const h of value.split(/\s+/)) otherHosts.add(h.toLowerCase());
        } else if (key === 'host') entries.push({ alias: value, host: '', port: null, keyFile: '' });
        else if (entries.length) {
          const e = entries.at(-1)!;
          if (key === 'hostname') e.host = value;
          if (key === 'port') e.port = value;
          if (key === 'identityfile') e.keyFile = value;
        }
      }
    }
    return { entries, otherHosts };
  }

  async #writeConfig(config: string, entries: readonly Entry[]): Promise<void> {
    const block = entries.length
      ? [
          BEGIN,
          '# Lo gestiona Minigit: los cambios dentro de este bloque se pierden.',
          ...entries.flatMap((e) => [`Host ${e.alias}`, `  HostName ${e.host}`, ...(e.port ? [`  Port ${e.port}`] : []), '  User git', `  IdentityFile "${e.keyFile}"`, '  IdentitiesOnly yes']),
          END,
          '',
        ].join('\n')
      : '';
    const start = config.indexOf(BEGIN);
    const end = config.indexOf(END);
    let next: string;
    if (start >= 0 && end > start) {
      const after = config.slice(end + END.length).replace(/^\r?\n/, '');
      next = config.slice(0, start) + block + after;
    } else {
      // Al principio: lo primero que encuentra ssh es lo que vale.
      next = block + config;
    }
    await mkdir(this.#sshDir, { recursive: true, mode: 0o700 });
    if (config) await copyFile(this.#configFile(), path.join(this.#sshDir, 'config.minigit.bak'));
    await writeFile(this.#configFile(), next, { mode: 0o600 });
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
