import { execFileSync } from 'node:child_process';

// Programas externos que Minigit necesita. Sin git no puede hacer nada; sin curl, los hooks no pueden
// avisar de los push (el resto funciona).
export function checkTools(env: NodeJS.ProcessEnv = process.env): { warnings: string[] } {
  if (!available('git', env)) {
    throw new Error('no encuentra git. Instálalo y comprueba que está en el PATH.');
  }
  const warnings: string[] = [];
  if (!available('curl', env)) {
    warnings.push('no encuentra curl: los push a Minigit no se replicarán solos hasta que lo instales.');
  }
  if (!available('git', env, ['lfs', 'version'])) {
    warnings.push('no encuentra git-lfs: los repositorios con Git LFS no se podrán replicar.');
  }
  return { warnings };
}

function available(program: string, env: NodeJS.ProcessEnv, args: readonly string[] = ['--version']): boolean {
  try {
    execFileSync(program, args, { env, stdio: 'ignore', windowsHide: true, timeout: 10_000 });
    return true;
  } catch {
    return false;
  }
}
