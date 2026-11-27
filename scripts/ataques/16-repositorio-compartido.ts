// Dos espejos que apuntan al mismo repositorio de una plataforma (escrito igual o casi igual).
const root = new URL('../../', import.meta.url).href;
const { createTestApp } = await import(root + 'test/support/fakes.ts');

const t = createTestApp();
const base = [
  { platform: 'uno', remote: 'https://uno.example/u/proyecto.git' },
  { platform: 'dos', remote: 'https://dos.example/u/proyecto.git' },
];
await t.app.registerMirror.execute({ name: 'a', targets: base });
for (const [label, remote] of [
  ['exactamente igual', 'https://uno.example/u/proyecto.git'],
  ['sin .git', 'https://uno.example/u/proyecto'],
  ['con barra final', 'https://uno.example/u/proyecto.git/'],
  ['en mayúsculas', 'https://UNO.example/U/Proyecto.git'],
] as const) {
  const r = await t.app.registerMirror
    .execute({ name: `b-${label.replace(/\W+/g, '')}`, targets: [{ platform: 'uno', remote }, { platform: 'dos', remote: `https://dos.example/otro/${label.length}.git` }] })
    .then(() => 'aceptado')
    .catch((e: Error) => `rechazado: ${e.message.slice(0, 70)}`);
  console.log(`segundo espejo con el mismo repositorio de "uno" (${label}) -> ${r}`);
}
