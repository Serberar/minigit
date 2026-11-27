import assert from 'node:assert/strict';
import type { IncomingMessage } from 'node:http';
import { describe, it } from 'node:test';
import { clientAddress, HttpAuth, LoginThrottle } from '../../src/infrastructure/in/http/auth.ts';

const API = 'a'.repeat(43);
const HOOK = 'h'.repeat(43);
const request = (headers: Record<string, string>) => ({ headers }) as unknown as IncomingMessage;
const cookieFrom = (setCookie: string) => setCookie.split(';')[0]!;

describe('autenticación HTTP', () => {
  it('la API acepta el token de acceso como Bearer, y nada más', () => {
    const auth = new HttpAuth({ apiToken: API, hookToken: HOOK });
    assert.ok(auth.allowsApi(request({ authorization: `Bearer ${API}` })));
    assert.ok(!auth.allowsApi(request({ authorization: `Bearer ${HOOK}` })));
    assert.ok(!auth.allowsApi(request({ authorization: 'Bearer ' })));
    assert.ok(!auth.allowsApi(request({ authorization: `Basic ${API}` })));
    assert.ok(!auth.allowsApi(request({})));
  });

  it('el hook solo vale con su propio token', () => {
    const auth = new HttpAuth({ apiToken: API, hookToken: HOOK });
    assert.ok(auth.allowsHook(request({ authorization: `Bearer ${HOOK}` })));
    assert.ok(!auth.allowsHook(request({ authorization: `Bearer ${API}` })));
  });

  it('la sesión es una cookie firmada que caduca y deja de valer si cambia el token', () => {
    let now = 1_000_000;
    const auth = new HttpAuth({ apiToken: API, hookToken: HOOK, sessionTtlMs: 1000, now: () => now });
    const setCookie = auth.sessionCookie(true);
    assert.match(setCookie, /HttpOnly; SameSite=Strict; Max-Age=1; Secure$/);
    const cookie = cookieFrom(setCookie);
    assert.ok(auth.allowsApi(request({ cookie })));

    const [name, value] = cookie.split('=');
    const [id, exp, sig] = value!.split('.');
    assert.ok(!auth.allowsApi(request({ cookie: `${name}=${id}.${Number(exp) + 999999}.${sig}` })), 'caducidad alterada');
    assert.ok(!auth.allowsApi(request({ cookie: `${name}=${id}.${exp}.firmafalsa` })));
    assert.ok(!auth.allowsApi(request({ cookie: `${name}=otro.${exp}.${sig}` })), 'identificador cambiado');

    const rotated = new HttpAuth({ apiToken: 'b'.repeat(43), hookToken: HOOK, now: () => now });
    assert.ok(!rotated.allowsApi(request({ cookie })));

    now += 1001;
    assert.ok(!auth.allowsApi(request({ cookie })), 'caducada');
  });

  it('cerrar sesión la revoca, y un servidor nuevo no conoce las sesiones anteriores', () => {
    const auth = new HttpAuth({ apiToken: API, hookToken: HOOK });
    const cookie = cookieFrom(auth.sessionCookie(false));
    const other = cookieFrom(auth.sessionCookie(false));
    auth.endSession(request({ cookie }));
    assert.ok(!auth.allowsApi(request({ cookie })));
    assert.ok(auth.allowsApi(request({ cookie: other })), 'las demás sesiones siguen');
    assert.ok(!new HttpAuth({ apiToken: API, hookToken: HOOK }).allowsApi(request({ cookie: other })));
  });

  it('detrás de un proxy de confianza, la dirección del cliente es la última de X-Forwarded-For', () => {
    const req = (xff?: string) =>
      ({ headers: xff === undefined ? {} : { 'x-forwarded-for': xff }, socket: { remoteAddress: '10.0.0.1' } }) as unknown as IncomingMessage;
    assert.equal(clientAddress(req('1.1.1.1, 2.2.2.2'), true), '2.2.2.2', 'la primera la puede inventar el cliente');
    assert.equal(clientAddress(req('1.1.1.1, 2.2.2.2'), false), '10.0.0.1', 'sin proxy de confianza no se mira la cabecera');
    assert.equal(clientAddress(req(), true), '10.0.0.1');
  });

  it('limita los intentos fallidos de inicio de sesión', () => {
    let now = 0;
    const throttle = new LoginThrottle({ max: 3, windowMs: 1000, now: () => now });
    for (let i = 0; i < 3; i++) throttle.fail('ip');
    assert.ok(throttle.blocked('ip'));
    assert.ok(!throttle.blocked('otra'));
    now = 1001;
    assert.ok(!throttle.blocked('ip'));
  });
});
