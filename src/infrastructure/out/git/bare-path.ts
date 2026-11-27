import path from 'node:path';

// Ruta del repositorio local (bare) de un espejo. El nombre ya viene validado por el dominio.
export function bareRepositoryPath(reposDir: string, name: string): string {
  return path.join(reposDir, `${name}.git`);
}
