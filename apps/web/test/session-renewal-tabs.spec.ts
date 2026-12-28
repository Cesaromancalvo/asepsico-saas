import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';

/* Dos pestañas con el acceso caducado. El refresh token es de un solo uso: repetirlo cierra la sesión entera. */

const g = globalThis as any;
const KEYS = ['window', 'document', 'fetch', 'localStorage'] as const;
const saved = Object.fromEntries(KEYS.map((key) => [key, g[key]]));
const savedNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
const setNavigator = (value: unknown) => Object.defineProperty(globalThis, 'navigator', { value, configurable: true, writable: true });
let cookie: string;
let refreshes: number;
let server: { access: boolean; open: boolean; token: number };

/** `navigator.locks`: un turno por nombre, compartido por las pestañas. */
function locks() {
  const queue = new Map<string, Promise<unknown>>();
  return { request: (name: string, run: () => Promise<unknown>) => {
    const mine = (queue.get(name) ?? Promise.resolve()).catch(() => undefined).then(run);
    queue.set(name, mine);
    return mine;
  } };
}
function storage() {
  const data = new Map<string, string>();
  return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => { data.set(k, v); }, removeItem: (k: string) => { data.delete(k); }, data };
}

/** Cada pestaña es una copia propia de la aplicación; comparten cookies, servidor, candado y localStorage. */
function tab(): { api: (path: string) => Promise<unknown>; logout: () => Promise<void> } {
  let module: any;
  jest.isolateModules(() => { module = require('../lib/api'); }); // eslint-disable-line @typescript-eslint/no-require-imports
  return module;
}

beforeEach(() => {
  cookie = 'c1'; refreshes = 0; server = { access: false, open: true, token: 1 };
  g.window = { location: { pathname: '/patients/', search: '', assign: () => undefined }, dispatchEvent: () => true, setTimeout: () => 0 };
  g.document = { get cookie() { return cookie && `csrf_token=${cookie}`; } };
  g.localStorage = undefined;
  setNavigator({});
  g.fetch = async (url: string) => {
    const path = url.replace(/^.*\/v1/, '');
    const reply = (status: number) => new Response('{}', { status });
    if (path === '/auth/refresh') {
      refreshes += 1;
      const sent = server.token; // la cookie viaja al salir la petición
      await new Promise((resolve) => setTimeout(resolve, 20));
      if (!server.open || sent !== server.token) { server.open = false; server.access = false; return reply(401); }
      server.token += 1; server.access = true; cookie = `c${server.token}`;
      return reply(200);
    }
    if (!server.access) return reply(401);
    if (path === '/auth/logout') { server.open = false; server.access = false; }
    return reply(200);
  };
});
afterEach(() => { Object.assign(g, saved); if (savedNavigator) Object.defineProperty(globalThis, 'navigator', savedNavigator); });

const both = () => Promise.all([tab(), tab()].map(({ api }) => api('/patients')));

describe.each([
  ['con navigator.locks', () => setNavigator({ locks: locks() })],
  ['sin navigator.locks, con turno en localStorage', () => { g.localStorage = storage(); }],
])('%s', (_name, setup) => {
  beforeEach(setup);

  it('dos pestañas a la vez: una sola renovación y las dos siguen con su sesión', async () => {
    await expect(both()).resolves.toHaveLength(2);
    expect([refreshes, server.open]).toEqual([1, true]);
  });

  it('si la renovación falla, la otra pestaña no se queda esperando y prueba la suya', async () => {
    const real = g.fetch;
    let first = true;
    g.fetch = (url: string) => { if (url.endsWith('/refresh') && first) { first = false; return Promise.reject(new TypeError('Failed to fetch')); } return real(url); };
    const results = await Promise.allSettled([tab(), tab()].map(({ api }) => api('/patients')));
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(server.open).toBe(true);
  });

  it('cerrar sesión mientras otra pestaña renueva la cierra de verdad', async () => {
    await Promise.all([tab().api('/patients').catch(() => undefined), tab().logout()]);
    expect([refreshes, server.open]).toEqual([1, false]);
  });
});

it('el turno no guarda nada de la sesión, se devuelve, y uno abandonado o con el reloj cambiado no bloquea', async () => {
  const store = storage();
  const written: string[] = [];
  g.localStorage = { ...store, setItem: (k: string, v: string) => { written.push(v); store.setItem(k, v); } };
  for (const until of [Date.now() - 1, Date.now() + 86_400_000]) {
    server.access = false;
    store.setItem('asepsico:renovar-sesion', `otra:${until}`);
    await tab().api('/patients');
    expect(store.data.size).toBe(0);
  }
  expect(refreshes).toBe(2);
  for (const value of written) expect(value).toMatch(/^[a-z0-9]+:\d+$/);
});

it('con localStorage bloqueado se renueva igualmente', async () => {
  g.localStorage = { getItem: () => { throw new Error('SecurityError'); } };
  await expect(tab().api('/patients')).resolves.toBeDefined();
});

it('control: sin ningún turno, las dos renuevan a la vez y la API cierra la sesión', async () => {
  void both().catch(() => undefined); // quien se queda sin sesión no contesta: se va a la entrada
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect([refreshes, server.open]).toEqual([2, false]);
});
