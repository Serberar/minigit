import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

// Reglas de la arquitectura hexagonal. Las dependencias solo apuntan hacia dentro:
// infraestructura -> puertos -> dominio. Solo la raíz de composición conoce los casos de uso concretos.

const SRC = fileURLToPath(new URL('../src/', import.meta.url));

type Layer =
  | 'domain'
  | 'ports-in'
  | 'ports-out'
  | 'application'
  | 'use-cases'
  | 'adapter-in'
  | 'adapter-out'
  | 'config'
  | 'root';

interface Rule {
  readonly may: readonly Layer[];
  // Puede usar módulos de Node (node:fs, node:http...).
  readonly io: boolean;
}

const RULES: Record<Layer, Rule> = {
  domain: { may: ['domain'], io: false },
  'ports-in': { may: ['domain', 'ports-in'], io: false },
  'ports-out': { may: ['domain', 'ports-out'], io: false },
  application: { may: ['domain', 'ports-in', 'ports-out', 'application'], io: false },
  'use-cases': { may: ['domain', 'ports-in', 'ports-out', 'application', 'use-cases'], io: false },
  'adapter-in': { may: ['ports-in', 'adapter-in'], io: true },
  'adapter-out': { may: ['domain', 'ports-out', 'adapter-out'], io: true },
  config: { may: ['domain', 'config'], io: true },
  root: { may: ['domain', 'ports-in', 'ports-out', 'application', 'use-cases', 'adapter-in', 'adapter-out', 'config', 'root'], io: true },
};

function layerOf(rel: string): Layer {
  const p = rel.split(path.sep).join('/');
  if (p.startsWith('domain/')) return 'domain';
  if (p.startsWith('application/ports/in/')) return 'ports-in';
  if (p.startsWith('application/ports/out/')) return 'ports-out';
  if (p.startsWith('application/use-cases/')) return 'use-cases';
  if (p.startsWith('application/')) return 'application';
  if (p.startsWith('infrastructure/in/')) return 'adapter-in';
  if (p.startsWith('infrastructure/out/')) return 'adapter-out';
  if (p.startsWith('infrastructure/config/')) return 'config';
  if (!p.includes('/')) return 'root';
  throw new Error(`Archivo fuera de cualquier capa: ${p}`);
}

// Cada adaptador (http, git, persistence...) es independiente de los demás.
function adapterOf(rel: string): string | null {
  const m = /^infrastructure\/((?:in|out)\/[^/]+)\//.exec(rel.split(path.sep).join('/'));
  return m?.[1] ?? null;
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    return entry.name.endsWith('.ts') ? [full] : [];
  });
}

const IMPORT = /(?:import|export)\s[^'";]*?from\s*['"]([^'"]+)['"]|import\s*\(\s*['"]([^'"]+)['"]\s*\)|import\s+['"]([^'"]+)['"]/g;

function importsOf(file: string): string[] {
  const code = readFileSync(file, 'utf8');
  return [...code.matchAll(IMPORT)].map((m) => m[1] ?? m[2] ?? m[3] ?? '');
}

describe('arquitectura hexagonal', () => {
  const files = sourceFiles(SRC);

  it('hay código en todas las capas', () => {
    const layers = new Set(files.map((f) => layerOf(path.relative(SRC, f))));
    for (const layer of Object.keys(RULES)) assert.ok(layers.has(layer as Layer), `falta la capa ${layer}`);
  });

  // Las plataformas son conectores independientes: solo sus adaptadores (y la raíz que los registra) las nombran.
  it('solo los conectores conocen las plataformas concretas', () => {
    const PLATFORM_NAMES = /github|gitlab|forgejo|codeberg|bitbucket|gitea/i;
    for (const file of files) {
      const rel = path.relative(SRC, file).split(path.sep).join('/');
      if (rel.startsWith('infrastructure/out/connectors/')) continue;
      const imports = importsOf(file);
      const code = readFileSync(file, 'utf8')
        .split(/\r?\n/)
        .filter((line) => !imports.some((spec) => line.includes(spec)))
        .join('\n');
      assert.doesNotMatch(code, PLATFORM_NAMES, `${rel} nombra una plataforma concreta`);
    }
  });

  for (const file of files) {
    const rel = path.relative(SRC, file);
    it(`${rel.split(path.sep).join('/')} respeta sus dependencias`, () => {
      const from = layerOf(rel);
      const rule = RULES[from];
      for (const spec of importsOf(file)) {
        if (spec.startsWith('node:')) {
          assert.ok(rule.io, `${rel}: la capa ${from} no puede usar ${spec}`);
          continue;
        }
        assert.ok(spec.startsWith('.'), `${rel}: "${spec}" debe importarse como node:${spec} o no usarse fuera de la raíz`);
        const target = path.relative(SRC, path.resolve(path.dirname(file), spec));
        assert.ok(!target.startsWith('..'), `${rel}: importa fuera de src: ${spec}`);
        const to = layerOf(target);
        assert.ok(rule.may.includes(to), `${rel}: la capa ${from} no puede depender de ${to} (${spec})`);
        const own = adapterOf(rel);
        const other = adapterOf(target);
        if (own && other) assert.equal(other, own, `${rel}: un adaptador no puede usar otro (${spec})`);
      }
    });
  }
});
