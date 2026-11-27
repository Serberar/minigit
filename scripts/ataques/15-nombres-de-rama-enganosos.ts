// Nombres de rama con caracteres invisibles o de control (válidos para git).
const root = new URL('../../', import.meta.url).href;
const { branchName } = await import(root + 'src/domain/values.ts');
const { runGit } = await import(root + 'src/infrastructure/out/git/run-git.ts');

const cases: [string, string][] = [
  ['inversión de texto (U+202E)', 'main\u202Egnp.exe'],
  ['aislamiento bidi (U+2067)', 'release\u2067x'],
  ['control C1 CSI (U+009B)', 'rama\u009B2J'],
  ['espacio de ancho cero (U+200B)', 'ma\u200Bin'],
  ['salto de línea Unicode (U+2028)', 'a\u2028b'],
];
for (const [what, name] of cases) {
  const git = await runGit(['check-ref-format', '--branch', name]);
  let minigit: string;
  try {
    branchName(name);
    minigit = 'lo acepta';
  } catch {
    minigit = 'lo rechaza';
  }
  console.log(`${what}: git ${git.code === 0 ? 'lo acepta' : 'lo rechaza'}; Minigit ${minigit}`);
}
