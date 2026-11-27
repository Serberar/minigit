import { DomainError } from './errors.ts';
import { platformId, type Platform } from './platform.ts';
import { mirrorName, remoteUrl, repositoryKey, type MirrorName, type RemoteUrl } from './values.ts';

export interface Target {
  readonly platform: Platform;
  readonly remote: RemoteUrl;
}

export interface MirrorSnapshot {
  readonly name: string;
  readonly targets: readonly { readonly platform: string; readonly remote: string }[];
  readonly createdAt: string;
}

export const MIN_TARGETS = 2;

// Un espejo: un repositorio de Minigit que se replica en varias plataformas, una por conector.
export class Mirror {
  readonly name: MirrorName;
  readonly targets: readonly Target[];
  readonly createdAt: Date;

  private constructor(name: MirrorName, targets: readonly Target[], createdAt: Date) {
    this.name = name;
    this.targets = Object.freeze(targets.map((t) => Object.freeze({ ...t })));
    this.createdAt = createdAt;
    Object.freeze(this);
  }

  static create(props: {
    name: string;
    targets: readonly { readonly platform: string; readonly remote: string }[];
    createdAt: Date;
  }): Mirror {
    const targets = props.targets.map((t) => ({ platform: platformId(t.platform), remote: remoteUrl(t.remote) }));
    if (targets.length < MIN_TARGETS) {
      throw DomainError.validation(`Un espejo necesita al menos ${MIN_TARGETS} plataformas.`);
    }
    if (new Set(targets.map((t) => t.platform)).size !== targets.length) {
      throw DomainError.validation('Cada plataforma solo puede aparecer una vez en un espejo.');
    }
    if (new Set(targets.map((t) => repositoryKey(t.remote))).size !== targets.length) {
      throw DomainError.validation('Dos plataformas no pueden apuntar al mismo repositorio.');
    }
    if (Number.isNaN(props.createdAt.getTime())) throw DomainError.validation('Fecha de creación no válida.');
    return new Mirror(mirrorName(props.name), targets, props.createdAt);
  }

  static restore(snapshot: MirrorSnapshot): Mirror {
    return Mirror.create({ name: snapshot.name, targets: snapshot.targets, createdAt: new Date(snapshot.createdAt) });
  }

  get platforms(): readonly Platform[] {
    return this.targets.map((t) => t.platform);
  }

  // Si alguna de sus plataformas es ese mismo repositorio (aunque esté escrito de otra forma).
  usesRepository(remote: string): boolean {
    const key = repositoryKey(remote);
    return this.targets.some((t) => repositoryKey(t.remote) === key);
  }

  has(platform: Platform): boolean {
    return this.targets.some((t) => t.platform === platform);
  }

  remoteFor(platform: Platform): RemoteUrl {
    const target = this.targets.find((t) => t.platform === platform);
    if (!target) throw DomainError.validation(`El espejo ${this.name} no usa la plataforma ${platform}.`);
    return target.remote;
  }

  // El mismo espejo con otro nombre (mismas plataformas y fecha de creación).
  renamed(name: string): Mirror {
    return Mirror.create({ name, targets: this.targets, createdAt: this.createdAt });
  }

  // El mismo espejo con otras plataformas.
  withTargets(targets: readonly { readonly platform: string; readonly remote: string }[]): Mirror {
    return Mirror.create({ name: this.name, targets, createdAt: this.createdAt });
  }

  toSnapshot(): MirrorSnapshot {
    return {
      name: this.name,
      targets: this.targets.map((t) => ({ platform: t.platform, remote: t.remote })),
      createdAt: this.createdAt.toISOString(),
    };
  }
}
