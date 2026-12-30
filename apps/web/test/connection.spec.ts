import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';
import { openModal } from '../components/SessionExpiredBanner';
import { api, ApiError } from '../lib/api';
import { portalCreate, portalOptions } from '../lib/booking-client';
import { MAYBE_SAVED, NO_CONNECTION } from '../lib/connection';
import { resetSessionOwnerForTests } from '../lib/session-owner';

/* Sin red, el navegador contesta en inglés: nadie debe leerlo. */

const g = globalThis as any;
const saved = g.fetch;
const cut = () => ({ ok: true, status: 200, clone() { return this; }, json: async () => { throw new TypeError('Load failed'); } });
const caught = (run: Promise<unknown>) => run.then(() => { throw new Error('tenía que fallar'); }, (error) => error);
beforeEach(() => resetSessionOwnerForTests());
afterEach(() => { g.fetch = saved; });

describe('sin respuesta de la API', () => {
  it.each([
    ['leer', () => api('/patients'), NO_CONNECTION],
    ['guardar', () => api('/sessions', { method: 'POST' }), MAYBE_SAVED],
    ['entrar', () => api('/auth/login', { method: 'POST' }), NO_CONNECTION],
    ['leer en el portal', () => portalOptions(), NO_CONNECTION],
    ['pedir cita en el portal', () => portalCreate('t', '2027-01-05T09:00:00.000Z'), MAYBE_SAVED],
  ])('%s: en español, y al guardar no afirma si se guardó', async (_name, run, text) => {
    for (const broken of [async () => { throw new TypeError('Failed to fetch'); }, async () => cut()]) {
      g.fetch = broken;
      const error = await caught(run());
      expect(error.message).toBe(text);
      expect(error).toBeInstanceOf(TypeError); // «Cerrar sesión» y otras lo usan para decir «sin conexión»
      expect(error).not.toBeInstanceOf(ApiError);
    }
  });

  it('un fallo interno tampoco se enseña en inglés; los mensajes propios de la API, sí', async () => {
    g.fetch = async () => new Response('{"message":"Internal server error"}', { status: 500 });
    expect((await caught(api('/patients'))).message).toBe('Ha habido un problema en AsePsico. Vuelve a intentarlo en un momento.');
    expect((await caught(api('/sessions', { method: 'POST' }))).message).toContain('Comprueba si el cambio se ha guardado');
    g.fetch = async () => new Response('{"message":"El almacén de documentos no responde."}', { status: 503 });
    expect((await caught(api('/patients'))).message).toBe('El almacén de documentos no responde.');
  });
});

it('el límite de peticiones se dice en español, también en el portal; el mensaje propio de la API se respeta', async () => {
  g.fetch = async () => new Response('{"message":"ThrottlerException: Too Many Requests"}', { status: 429 });
  for (const run of [() => api('/patients'), () => api('/auth/login', { method: 'POST' }), () => portalOptions()]) {
    expect((await caught(run())).message).toBe('Demasiadas peticiones seguidas. Espera un minuto y vuelve a intentarlo.');
  }
  g.fetch = async () => new Response('{"message":"Demasiados intentos fallidos. Espera 5 minutos."}', { status: 429 });
  expect((await caught(api('/auth/login', { method: 'POST' }))).message).toBe('Demasiados intentos fallidos. Espera 5 minutos.');
});

it('el aviso de sesión caducada va en el diálogo modal de encima, no en uno abierto sin tapar la página', () => {
  const dialog = (name: string, modal: boolean) => ({ name, matches: (selector: string) => selector === ':modal' && modal });
  const page = (...open: unknown[]) => ({ querySelectorAll: () => open }) as any;
  expect(openModal(page())).toBeNull();
  expect(openModal(page(dialog('suelto', false)))).toBeNull();
  expect(openModal(page(dialog('pago', true), dialog('fecha', true), dialog('suelto', false)))).toMatchObject({ name: 'fecha' });
});
