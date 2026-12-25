import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { api } from '../lib/api';
import { fetchViewer, invalidateViewer } from '../lib/clinical';
import { announceLogout, listenLogouts, noteOwner, onPageShow, onVisible, resetSessionOwnerForTests } from '../lib/session-owner';

/* Nada de una sesión cerrada, o de otra persona, se queda a la vista ni se guarda a su nombre. Datos ficticios. */

const g = globalThis as any;
const saved = { BroadcastChannel: g.BroadcastChannel, window: g.window, document: g.document, fetch: g.fetch };
let reload: jest.Mock;
let calls: string[];
let session: { userId: string | null; csrf: string; expired?: boolean; mfa?: boolean; terms?: boolean; down?: boolean };
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
const visibility = () => g.document.documentElement.style.visibility;

beforeEach(() => {
  resetSessionOwnerForTests(); invalidateViewer();
  reload = jest.fn(); calls = [];
  session = { userId: 'marta', csrf: 'c1' };
  g.window = { location: { pathname: '/agenda/session/', search: '', reload, assign: jest.fn() }, addEventListener: jest.fn(), dispatchEvent: () => true };
  g.document = { visibilityState: 'visible', documentElement: { style: {} }, get cookie() { return session.expired || !session.userId ? '' : `csrf_token=${session.csrf}`; } };
  g.fetch = async (url: string, init: RequestInit = {}) => {
    const path = url.replace(/^.*\/v1/, '');
    calls.push(`${init.method ?? 'GET'} ${path}`);
    const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
    if (path === '/auth/refresh') { if (!session.userId) return reply(401, {}); session.expired = false; session.csrf += 'r'; return reply(200, {}); }
    if (!session.userId || session.expired) return reply(401, { message: 'Unauthorized' });
    if (path === '/auth/me' && session.down) return reply(503, {});
    if (session.terms) return reply(428, { code: 'TERMS_ACCEPTANCE_REQUIRED' });
    if (session.mfa) return reply(403, { code: 'MFA_SETUP_REQUIRED' });
    return reply(200, path === '/auth/me' ? { userId: session.userId, role: 'THERAPIST' } : { ok: true });
  };
});
afterEach(() => { Object.assign(g, saved); });
const save = () => { const state = { value: 'esperando' }; api('/sessions/1/notes', { method: 'PATCH', body: '{}' }).then(() => { state.value = 'guardado'; }, (e: Error) => { state.value = e.message; }); return state; };

describe('botón «Atrás» tras cerrar sesión', () => {
  it('una página restaurada se oculta y se pide de nuevo; una carga normal, no', () => {
    onPageShow({ persisted: false });
    expect(reload).not.toHaveBeenCalled();
    onPageShow({ persisted: true });
    expect([visibility(), reload.mock.calls.length]).toEqual(['hidden', 1]);
  });
  it('también el portal del paciente, pero no las pantallas públicas', () => {
    for (const [path, times] of [['/portal/', 1], ['/portal', 1], ['/login/', 0], ['/portal/alta/', 0], ['/portal/login/', 0], ['/legal/', 0]] as const) {
      resetSessionOwnerForTests(); reload.mockClear(); g.window.location.pathname = path;
      onPageShow({ persisted: true });
      expect([path, reload.mock.calls.length]).toEqual([path, times]);
    }
  });
});

describe('otra persona entra en otra pestaña', () => {
  it('al volver a la pestaña se oculta y se recarga', async () => {
    await fetchViewer();
    session = { userId: 'zoe', csrf: 'c2' };
    onVisible(); await settle();
    expect([visibility(), reload.mock.calls.length]).toEqual(['hidden', 1]);
  });
  it('al guardar, lo escrito no sale con la sesión de la otra persona', async () => {
    await fetchViewer();
    session = { userId: 'zoe', csrf: 'c2' };
    const state = save(); await settle();
    expect(calls).not.toContain('PATCH /sessions/1/notes');
    expect([state.value, reload.mock.calls.length]).toEqual(['esperando', 1]);
  });
  it('si la suya también ha caducado, la renovación no repite el guardado a su nombre', async () => {
    await fetchViewer();
    session = { userId: 'zoe', csrf: 'c2', expired: true };
    save(); await settle();
    expect(calls.filter((c) => c === 'PATCH /sessions/1/notes')).toHaveLength(1); // solo el intento sin sesión (401)
    expect(reload).toHaveBeenCalledTimes(1);
  });
  it('también si a la otra persona aún se le pide la verificación en dos pasos', async () => {
    await fetchViewer();
    session = { userId: 'zoe', csrf: 'c2', mfa: true };
    onVisible(); await settle();
    expect(reload).toHaveBeenCalledTimes(1);
  });
});

describe('hay condiciones nuevas sin aceptar (428)', () => {
  it.each(['zoe', 'marta'])('%s tiene la sesión: no sale nada y se recarga, que es lo que lleva a /terms', async (userId) => {
    await fetchViewer();
    session = { userId, csrf: 'c2', terms: true };
    const state = save(); await settle();
    expect(calls).not.toContain('PATCH /sessions/1/notes');
    expect([state.value, visibility(), reload.mock.calls.length]).toEqual(['esperando', 'hidden', 1]);
  });
});

describe('«Cerrar sesión» en otra pestaña', () => {
  let tabs: any[];
  // Como en el navegador: el mensaje llega a los demás canales, nunca al que lo envía.
  beforeEach(() => { tabs = []; g.BroadcastChannel = class { onmessage: any; constructor() { tabs.push(this); } close() { /* */ } postMessage(data: unknown) { tabs.filter((t) => t !== this).forEach((t) => t.onmessage?.({ data })); } }; });
  it('esta pestaña se oculta y se recarga, sin preguntar si se sale sin guardar', async () => {
    await fetchViewer(); listenLogouts();
    new g.BroadcastChannel().postMessage('portal'); // el cierre de un paciente no es cosa del equipo
    expect(reload).not.toHaveBeenCalled();
    new g.BroadcastChannel().postMessage('staff');
    expect([visibility(), reload.mock.calls.length]).toEqual(['hidden', 1]);
    expect(g.window.addEventListener).toHaveBeenCalledWith('beforeunload', expect.any(Function), { capture: true });
  });
  it('la que cierra avisa a las demás y no se recarga ella', async () => {
    await fetchViewer(); listenLogouts();
    const other = new g.BroadcastChannel(); other.onmessage = jest.fn();
    announceLogout();
    expect([other.onmessage.mock.calls.length, reload.mock.calls.length]).toEqual([1, 0]);
  });
  it('si la sesión solo caduca no se avisa a nadie', async () => {
    await fetchViewer(); listenLogouts();
    const other = new g.BroadcastChannel(); other.onmessage = jest.fn();
    session = { userId: null, csrf: '' };
    save(); await settle();
    expect([other.onmessage.mock.calls.length, reload.mock.calls.length]).toEqual([0, 0]);
  });
});

describe('sigue siendo la misma persona', () => {
  it('vuelve a entrar en otra pestaña y guarda: no se recarga ni se pierde lo escrito', async () => {
    await fetchViewer();
    session = { userId: 'marta', csrf: 'c2' };
    onVisible();
    const state = save(); await settle();
    expect([state.value, reload.mock.calls.length]).toEqual(['guardado', 0]);
    expect(calls.filter((c) => c === 'GET /auth/me')).toHaveLength(2); // una sola comprobación, compartida
    save(); await settle();
    expect(calls.filter((c) => c === 'GET /auth/me')).toHaveLength(2);
  });
  it('con la sesión caducada y nadie dentro, lo escrito sigue en pantalla', async () => {
    await fetchViewer();
    session = { userId: null, csrf: '' };
    onVisible();
    const state = save(); await settle();
    expect(reload).not.toHaveBeenCalled();
    expect(state.value).toContain('Tu sesión ha caducado');
  });
  it('si no se puede comprobar, no se guarda y se dice', async () => {
    noteOwner('marta', 'c0');
    session.down = true;
    const state = save(); await settle();
    expect(calls).not.toContain('PATCH /sessions/1/notes');
    expect(state.value).toBe('No hemos podido comprobar tu sesión. Vuelve a intentarlo.');
  });
});
