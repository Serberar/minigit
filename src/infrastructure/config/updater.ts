import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, readdir, rename, rm } from 'node:fs/promises';
import path from 'node:path';

// Actualizaciones de la app de escritorio desde las releases del proyecto (la dirección de la última está en
// package.json, "updates"). Solo cuentan las publicadas (un borrador no llega a nadie). El .exe nuevo se descarga,
// se comprueba su huella SHA-256 (la que el servicio publica con cada archivo de la release; sin ella no se
// instala) y se instala con "--install", que para esta app y la sustituye por la nueva.

// En Linux, lo mismo con el paquete .deb, que instala apt.
const WINDOWS_ASSET = /^minigit\.exe$/;
const DEB_ARCH: Partial<Record<NodeJS.Architecture, string>> = { x64: 'amd64', arm64: 'arm64' };

function assetName(platform: NodeJS.Platform, arch: NodeJS.Architecture): RegExp {
  return platform === 'linux' ? new RegExp(`^minigit_[0-9.]+_${DEB_ARCH[arch] ?? arch}\\.deb$`) : WINDOWS_ASSET;
}

export interface UpdateStatus {
  readonly current: string;
  // La versión publicada más nueva, si es más nueva que la de ahora; si no, null.
  readonly available: string | null;
  // Página de la release (para ver las novedades).
  readonly page: string | null;
  // Se puede instalar desde la app (el .exe tiene huella y esta app es el .exe instalado).
  readonly canInstall: boolean;
  readonly checkedAt: string | null;
  // Por qué no se pudo comprobar la última vez (sin conexión...), o null.
  readonly error: string | null;
  readonly installing: boolean;
}

interface Asset {
  readonly url: string;
  readonly sha256: string;
}

export interface UpdaterOptions {
  readonly current: string;
  // Dónde se descarga el .exe nuevo.
  readonly downloadDir: string;
  // Esta app es el .exe (con Node y el código, no se puede sustituir a sí misma).
  readonly selfInstall: boolean;
  // Arranca el .exe descargado con "--install" (o instala el .deb; si devuelve una promesa rechazada, no se hizo).
  readonly runInstaller: (file: string) => void | Promise<void>;
  readonly platform?: NodeJS.Platform;
  readonly arch?: NodeJS.Architecture;
  // La dirección de la API que da la última release publicada.
  readonly latestUrl: string;
  readonly fetch?: typeof fetch;
  readonly now?: () => Date;
  // Si tras lanzar el instalador esta app sigue en marcha pasado este tiempo, la instalación no se hizo.
  readonly installTimeoutMs?: number;
}

// "v1.2.3" → [1, 2, 3]; lo que no son números se ignora.
export function versionParts(tag: string): number[] {
  return (tag.match(/\d+/g) ?? []).slice(0, 3).map(Number);
}

export function isNewer(candidate: string, current: string): boolean {
  const a = versionParts(candidate);
  const b = versionParts(current);
  for (let i = 0; i < 3; i++) {
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
  }
  return false;
}

export class Updater {
  readonly #o: UpdaterOptions;
  readonly #fetch: typeof fetch;
  readonly #platform: NodeJS.Platform;
  #available: { version: string; page: string; asset: Asset | null } | null = null;
  #checkedAt: string | null = null;
  #error: string | null = null;
  #installing = false;

  constructor(options: UpdaterOptions) {
    this.#o = options;
    this.#fetch = options.fetch ?? fetch;
    this.#platform = options.platform ?? process.platform;
  }

  status(): UpdateStatus {
    return {
      current: this.#o.current,
      available: this.#available?.version ?? null,
      page: this.#available?.page ?? null,
      canInstall: Boolean(this.#available?.asset) && this.#o.selfInstall,
      checkedAt: this.#checkedAt,
      error: this.#error,
      installing: this.#installing,
    };
  }

  // Pregunta por la última release publicada. Sin conexión no es un error grave: se dice y ya está.
  async check(): Promise<UpdateStatus> {
    try {
      const res = await this.#fetch(this.#o.latestUrl, {
        headers: { Accept: 'application/json', 'User-Agent': `Minigit/${this.#o.current}` },
        signal: AbortSignal.timeout(15_000),
      });
      // Todavía no hay ninguna release publicada.
      if (res.status === 404) this.#available = null;
      else if (!res.ok) throw new Error(`el servidor de versiones respondió ${res.status}`);
      else {
        const release = (await res.json()) as { tag_name?: unknown; html_url?: unknown; draft?: unknown; prerelease?: unknown; assets?: unknown };
        const tag = typeof release.tag_name === 'string' ? release.tag_name : '';
        const newer = !release.draft && !release.prerelease && tag && isNewer(tag, this.#o.current);
        this.#available = newer ? { version: tag.replace(/^v/i, ''), page: typeof release.html_url === 'string' ? release.html_url : '', asset: publishedAsset(release.assets, assetName(this.#platform, this.#o.arch ?? process.arch)) } : null;
      }
      this.#error = null;
    } catch (error) {
      this.#error = `No se pudo comprobar si hay versión nueva: ${error instanceof Error ? error.message : String(error)}`;
    }
    this.#checkedAt = (this.#o.now?.() ?? new Date()).toISOString();
    return this.status();
  }

  // Descarga el .exe nuevo, comprueba que es el publicado y lo instala (esta app se cerrará y se abrirá la nueva).
  async install(): Promise<UpdateStatus> {
    const available = this.#available;
    if (!available) throw new Error('No hay ninguna versión nueva.');
    if (!this.#o.selfInstall) throw new Error('Esta copia de Minigit no se puede actualizar sola: descarga la versión nueva desde su página.');
    if (!available.asset) throw new Error('La versión nueva no trae su instalador con la huella: descárgala desde su página.');
    if (this.#installing) return this.status();
    this.#installing = true;
    try {
      const exe = await this.#download(available.asset, available.version);
      const run = this.#o.runInstaller(exe);
      if (run) {
        void run.catch((error: unknown) => {
          this.#installing = false;
          this.#error = error instanceof Error ? error.message : String(error);
        });
      }
      // El instalador cierra esta app: si sigue aquí al rato, no se hizo (lo bloqueó el antivirus, se canceló...).
      setTimeout(() => {
        if (!this.#installing) return;
        this.#installing = false;
        this.#error = 'La versión nueva se descargó pero no llegó a instalarse. Vuelve a intentarlo.';
      }, this.#o.installTimeoutMs ?? 3 * 60_000).unref?.();
    } catch (error) {
      this.#installing = false;
      throw error;
    }
    return this.status();
  }

  // Borra lo descargado en otras actualizaciones: si esta app está en marcha, ya no hace falta.
  async cleanup(): Promise<void> {
    const files = await readdir(this.#o.downloadDir).catch(() => [] as string[]);
    await Promise.all(files.filter((f) => /^Minigit-.*\.(exe|deb)(\.parcial)?$/i.test(f)).map((f) => rm(path.join(this.#o.downloadDir, f), { force: true }).catch(() => undefined)));
  }

  async #download(asset: Asset, version: string): Promise<string> {
    await mkdir(this.#o.downloadDir, { recursive: true });
    const target = path.join(this.#o.downloadDir, `Minigit-${version.replace(/[^0-9A-Za-z.-]/g, '')}.${this.#platform === 'linux' ? 'deb' : 'exe'}`);
    const partial = `${target}.parcial`;
    const res = await this.#fetch(asset.url, { headers: { 'User-Agent': `Minigit/${this.#o.current}` }, signal: AbortSignal.timeout(15 * 60_000) });
    if (!res.ok || !res.body) throw new Error(`No se pudo descargar la versión nueva (respondió ${res.status}).`);
    const hash = createHash('sha256');
    const out = createWriteStream(partial);
    try {
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        hash.update(value);
        if (!out.write(value)) await new Promise<void>((r) => out.once('drain', () => r()));
      }
      await new Promise<void>((resolve, reject) => out.end((error?: Error | null) => (error ? reject(error) : resolve())));
      if (hash.digest('hex') !== asset.sha256) throw new Error('La descarga no coincide con la publicada (huella SHA-256 distinta): no se instala. Vuelve a intentarlo.');
      await rename(partial, target);
      return target;
    } catch (error) {
      // En Windows no se puede borrar un archivo abierto: primero se cierra del todo.
      if (!out.closed) await new Promise<void>((r) => out.destroy().once('close', () => r()));
      await rm(partial, { force: true }).catch(() => undefined);
      throw error;
    }
  }
}

// El instalador de este sistema que trae la release, solo si trae su huella SHA-256.
function publishedAsset(assets: unknown, wanted: RegExp): Asset | null {
  if (!Array.isArray(assets)) return null;
  for (const a of assets as Record<string, unknown>[]) {
    const name = typeof a['name'] === 'string' ? a['name'].toLowerCase() : '';
    const digest = typeof a['digest'] === 'string' ? a['digest'].toLowerCase() : '';
    const url = typeof a['browser_download_url'] === 'string' ? a['browser_download_url'] : '';
    if (wanted.test(name) && /^sha256:[0-9a-f]{64}$/.test(digest) && /^https:\/\//.test(url)) return { url, sha256: digest.slice('sha256:'.length) };
  }
  return null;
}
