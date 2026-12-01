import type { GitIdentity, LocalIdentityStore } from '../../../application/ports/out/local-identity.ts';
import { runGit } from './run-git.ts';

export interface GitLocalIdentityOptions {
  // Configuración global de git. Por defecto, la que use git (--global).
  readonly gitConfig?: string;
}

// La identidad global de git (user.name y user.email), sin tocar nada más de la configuración.
export class GitLocalIdentity implements LocalIdentityStore {
  readonly #env: NodeJS.ProcessEnv | undefined;

  constructor(options: GitLocalIdentityOptions = {}) {
    this.#env = options.gitConfig ? { GIT_CONFIG_GLOBAL: options.gitConfig } : undefined;
  }

  async globalIdentity(): Promise<GitIdentity> {
    return { name: await this.#get('user.name'), email: await this.#get('user.email') };
  }

  async setGlobalIdentity(identity: GitIdentity): Promise<void> {
    for (const [key, value] of [['user.name', identity.name], ['user.email', identity.email]] as const) {
      const r = await this.#git(['config', '--global', key, value]);
      if (r.code !== 0) throw new Error(r.stderr.trim() || 'git config falló.');
    }
  }

  // Un valor de la configuración global; vacío si no está.
  async #get(key: string): Promise<string> {
    const r = await this.#git(['config', '--global', key]);
    return r.code === 0 ? r.stdout.trim() : '';
  }

  #git(args: string[]) {
    return runGit(args, this.#env ? { env: this.#env } : {});
  }
}
