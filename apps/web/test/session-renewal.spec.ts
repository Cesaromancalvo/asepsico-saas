import { afterEach, beforeEach, expect, it } from '@jest/globals';
import { api, logout } from '../lib/api';
import { resetSessionOwnerForTests } from '../lib/session-owner';

/* Con el acceso caducado (15 min) y el refresh token de un solo uso, como en la API: repetirlo cierra la sesión. */

const g = globalThis as any;
const saved = { window: g.window, document: g.document, fetch: g.fetch };
let calls: string[];
let server: { access: boolean; open: boolean; renewing: boolean };

beforeEach(() => {
  resetSessionOwnerForTests();
  calls = []; server = { access: false, open: true, renewing: false };
  g.window = { location: { pathname: '/patients/', search: '', assign: () => undefined }, dispatchEvent: () => true, setTimeout: () => 0 };
  g.document = { cookie: 'csrf_token=c1' };
  g.fetch = async (url: string) => {
    const path = url.replace(/^.*\/v1/, ''); calls.push(path);
    const reply = (status: number) => new Response('{}', { status });
    if (path === '/auth/refresh') {
      if (server.renewing) server.open = false; // el mismo token por segunda vez
      server.renewing = true;
      await new Promise((resolve) => setTimeout(resolve, 5));
      server.renewing = false;
      if (!server.open) return reply(401);
      server.access = true; return reply(200);
    }
    if (!server.access) return reply(401);
    if (path === '/auth/logout') { server.open = false; server.access = false; }
    return reply(200);
  };
});
afterEach(() => { Object.assign(g, saved); });

it('varias peticiones a la vez renuevan una sola vez y todas siguen adelante', async () => {
  await expect(Promise.all(['/patients', '/tasks', '/sessions'].map((path) => api(path)))).resolves.toHaveLength(3);
  expect(calls.filter((path) => path === '/auth/refresh')).toHaveLength(1);
  server.access = false; // otros 15 minutos después se vuelve a renovar
  await api('/patients');
  expect(calls.filter((path) => path === '/auth/refresh')).toHaveLength(2);
});

it('«Cerrar sesión» con el acceso caducado cierra de verdad la sesión', async () => {
  await logout();
  expect(server.open).toBe(false);
  expect(calls).toEqual(['/auth/logout', '/auth/refresh', '/auth/logout']);
});

it('si no hay sesión que renovar, cerrar no falla; si la API falla, sí', async () => {
  server.open = false;
  await expect(logout()).resolves.toBeUndefined();
  g.fetch = async () => new Response('{}', { status: 503 });
  await expect(logout()).rejects.toThrow();
});

it('403 porque falta csrf_token: se renueva una vez y se repite el cierre', async () => {
  server.access = true;
  let csrf = false;
  const real = g.fetch;
  g.fetch = async (url: string) => {
    if (url.endsWith('/auth/logout') && !csrf) { calls.push('/auth/logout'); return new Response('{}', { status: 403 }); }
    const response = await real(url);
    if (url.endsWith('/auth/refresh') && response.ok) csrf = true;
    return response;
  };
  await logout();
  expect(server.open).toBe(false);
  expect(calls).toEqual(['/auth/logout', '/auth/refresh', '/auth/logout']);
});

it('403 y la renovación da 401: no queda sesión que cerrar', async () => {
  g.fetch = async (url: string) => { calls.push(url.replace(/^.*\/v1/, '')); return new Response('{}', { status: url.endsWith('/auth/refresh') ? 401 : 403 }); };
  await expect(logout()).resolves.toBeUndefined();
  expect(calls).toEqual(['/auth/logout', '/auth/refresh']);
});

it('403 también después de renovar: falla sin insistir más', async () => {
  g.fetch = async (url: string) => { calls.push(url.replace(/^.*\/v1/, '')); return new Response('{}', { status: url.endsWith('/auth/refresh') ? 200 : 403 }); };
  await expect(logout()).rejects.toThrow('No se ha podido cerrar la sesión.');
  expect(calls).toEqual(['/auth/logout', '/auth/refresh', '/auth/logout']);
});
