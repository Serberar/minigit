import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { createTestApp, TARGETS } from '../support/fakes.ts';

const kind = (k: string) => (e: unknown) => (e as { kind?: string }).kind === k;

// Cuentas de las plataformas configuradas desde la interfaz, con dobles.
describe('cuentas configuradas desde la interfaz', () => {
  let t: ReturnType<typeof createTestApp>;
  const s = () => t.app.accountSetup;

  beforeEach(() => {
    t = createTestApp();
  });

  it('guarda una cuenta, la comprueba con la plataforma y nunca devuelve el token', async () => {
    const r = await s().save({ family: 'uno', account: '', values: { TOKEN: ' tok-123 ', USER: 'ana' } });
    assert.deepEqual(r, { connector: 'uno', check: { ok: true, message: 'Conectado como yo-uno.' } });
    const v = await s().get();
    assert.deepEqual(v.accounts, [{ family: 'uno', account: null, connector: 'uno', values: { USER: 'ana' }, secretsSet: ['TOKEN'] }]);
    assert.ok(!JSON.stringify(v).includes('tok-123'));
    assert.deepEqual(t.setup.saved.get('uno/'), { TOKEN: 'tok-123', USER: 'ana' }, 'sin espacios alrededor');
  });

  it('cambiar solo un campo deja el token; una cuenta extra lleva nombre', async () => {
    await s().save({ family: 'uno', account: 'Trabajo', values: { TOKEN: 't' } });
    await s().save({ family: 'uno', account: 'trabajo', values: { URL: 'https://uno.empresa.example' } });
    assert.deepEqual(t.setup.saved.get('uno/trabajo'), { TOKEN: 't', URL: 'https://uno.empresa.example' });
  });

  it('si la plataforma no acepta el token, se guarda igual y se dice por qué', async () => {
    t.api.failing.add('uno');
    const r = await s().save({ family: 'uno', account: '', values: { TOKEN: 'malo' } });
    assert.equal(r.check.ok, false);
    assert.match(r.check.message, /no lo acepta: token caducado/);
  });

  it('rechaza datos no válidos sin guardar nada', async () => {
    const bad: [string, string, Record<string, unknown>][] = [
      ['nada', '', { TOKEN: 'x' }],
      ['uno', 'con espacio', { TOKEN: 'x' }],
      ['uno', 'ñandú', { TOKEN: 'x' }],
      ['uno', '', { OTRO: 'x' }],
      ['uno', '', { TOKEN: 'dos palabras' }],
      ['uno', '', { TOKEN: 3 }],
      ['uno', '', { TOKEN: 'x', URL: 'ftp://x.example' }],
      ['uno', '', { TOKEN: 'x', URL: 'https://user:pw@x.example' }],
      ['uno', '', { TOKEN: 'x', USER: 'a\nb' }],
      ['uno', '', { USER: 'ana' }],
      ['uno', '', { TOKEN: '' }],
    ];
    for (const [family, account, values] of bad) {
      await assert.rejects(s().save({ family, account, values }), (e: any) => ['validation', 'not_found'].includes(e.kind), JSON.stringify([family, account, values]));
    }
    assert.equal(t.setup.saved.size, 0);
    t.setup.failNext = 'URL de plataforma no válida';
    await assert.rejects(s().save({ family: 'uno', account: '', values: { TOKEN: 'x' } }), kind('validation'));
  });

  it('no deja quitar una cuenta que usan los espejos', async () => {
    await s().save({ family: 'uno', account: '', values: { TOKEN: 'x' } });
    await t.app.registerMirror.execute({ name: 'proyecto', targets: TARGETS });
    await assert.rejects(s().remove({ family: 'uno', account: '' }), kind('conflict'));
    await s().save({ family: 'uno', account: 'otra', values: { TOKEN: 'x' } });
    assert.deepEqual((await s().remove({ family: 'uno', account: 'otra' })).accounts.map((a) => a.connector), ['uno']);
    await assert.rejects(s().remove({ family: 'uno', account: 'otra' }), kind('not_found'));
  });

  it('si lo guardado no se pudo leer, no deja guardar ni quitar encima; empezar de nuevo lo arregla', async () => {
    await s().save({ family: 'uno', account: '', values: { TOKEN: 'x' } });
    t.setup.unreadable = 'No se pudieron descifrar las credenciales guardadas.';
    assert.match((await s().get()).problem!, /descifrar/);
    await assert.rejects(s().save({ family: 'uno', account: 'otra', values: { TOKEN: 'y' } }), kind('conflict'));
    await assert.rejects(s().remove({ family: 'uno', account: '' }), kind('conflict'));
    const v = await s().reset();
    assert.deepEqual([v.problem, v.accounts], [null, []]);
    assert.equal((await s().save({ family: 'uno', account: '', values: { TOKEN: 'y' } })).check.ok, true);
  });

  it('cambiar el servidor de una cuenta no puede dejar sin funcionar sus espejos', async () => {
    await t.app.registerMirror.execute({ name: 'proyecto', targets: TARGETS });
    // La cuenta principal "uno" (sin guardar todavía) la usa el espejo: se pide conservar su dirección.
    await assert.rejects(s().save({ family: 'uno', account: '', values: { TOKEN: 'x', URL: 'https://otro.example' } }), kind('validation'));
    assert.deepEqual(t.setup.kept.at(-1), ['https://uno.example/u/proyecto.git']);
    assert.equal(t.setup.saved.size, 0);
    // Una cuenta extra nueva no la usa ningún espejo.
    await s().save({ family: 'uno', account: 'casa', values: { TOKEN: 'x', URL: 'https://otro.example' } });
    assert.deepEqual(t.setup.kept.at(-1), []);
  });

  it('en un servidor (cuentas del entorno) no existe', async () => {
    t.setup.on = false;
    await assert.rejects(s().get(), kind('not_found'));
    await assert.rejects(s().save({ family: 'uno', account: '', values: { TOKEN: 'x' } }), kind('not_found'));
  });
});
