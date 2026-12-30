import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { ReactNode } from 'react';

/* Falta la cookie CSRF o ya no es la buena: nadie lee «Token CSRF inválido o ausente» ni pierde lo escrito. Datos ficticios. */

jest.mock('next/navigation', () => ({ useRouter: () => ({ replace: () => undefined }) }));
jest.mock('next/link', () => ({ __esModule: true, default: ({ children }: { children: ReactNode }) => children }));
jest.mock('../components/PortalBooking', () => ({ __esModule: true, default: () => null }));

import PortalPage from '../app/portal/page';
import { api, resetSessionRedirectForTests, SESSION_EXPIRED, SESSION_EXPIRED_EVENT, SESSION_EXPIRED_MESSAGE } from '../lib/api';
import { portalCreate } from '../lib/booking-client';
import { CSRF_REJECTED } from '../lib/csrf';
import { noteOwner, resetSessionOwnerForTests } from '../lib/session-owner';
import { mount } from './mini-render';

const g = globalThis as any;
const saved = { window: g.window, document: g.document, fetch: g.fetch, FormData: g.FormData };
const rejected = () => new Response(JSON.stringify({ message: CSRF_REJECTED, error: 'Forbidden', statusCode: 403 }), { status: 403 });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

let calls: string[];
let events: string[];
let cookies: Record<string, string>;
let listeners: Record<string, () => void>;

beforeEach(() => {
  resetSessionOwnerForTests(); resetSessionRedirectForTests();
  calls = []; events = []; cookies = {}; listeners = {};
  g.window = {
    location: { pathname: '/patients/', search: '', hash: '', assign: (to: string) => { calls.push(`ir a ${to}`); }, reload: () => { calls.push('recargar'); } },
    addEventListener: (type: string, fn: () => void) => { listeners[type] = fn; }, removeEventListener: () => undefined,
    dispatchEvent: (event: Event) => { events.push(event.type); listeners[event.type]?.(); return true; }, setTimeout: () => 0,
  };
  g.document = { documentElement: { style: {} }, get cookie() { return Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join('; '); }, getElementById: () => ({ value: 'Escrito por Ana' }) };
  g.FormData = class { get() { return 'Escrito por Ana'; } };
});
afterEach(() => { Object.assign(g, saved); });

it('el texto que se reconoce es el que manda la API', () => {
  expect(readFileSync(resolve(__dirname, '../../api/src/common/guards/csrf.guard.ts'), 'utf8')).toContain(`ForbiddenException('${CSRF_REJECTED}')`);
});

describe('equipo', () => {
  /** Como la API: guarda solo si la cabecera trae la cookie actual; al renovar llega una nueva. */
  function server({ refresh = 200, cookieArrives = true, me = 'marta' } = {}) {
    g.fetch = async (url: string, init: RequestInit = {}) => {
      const path = url.replace(/^.*\/v1/, ''); calls.push(`${init.method ?? 'GET'} ${path}`);
      if (path === '/auth/refresh') { if (refresh === 200 && cookieArrives) cookies.csrf_token = 'nueva'; return json({}, refresh); }
      if (path === '/auth/me') return json({ userId: me });
      return new Headers(init.headers).get('x-csrf-token') === 'nueva' ? json({ ok: true }, 201) : rejected();
    };
  }
  const save = () => api('/patients', { method: 'POST', body: '{}' });

  it.each([['falta', {}], ['ya no es la buena', { csrf_token: 'vieja' }]])('la cookie %s: se renueva, se repite una vez y no se entera nadie', async (_name, before) => {
    cookies = { ...before } as Record<string, string>;
    server();
    await expect(save()).resolves.toEqual({ ok: true });
    expect(calls).toEqual(['POST /patients', 'POST /auth/refresh', 'POST /patients']);
    expect(events).toEqual([]);
  });

  it.each([['no queda sesión que renovar', { refresh: 401 }, 2], ['la cookie no llega ni renovando', { cookieArrives: false }, 3]])('%s: aviso de sesión caducada, sin salir de la pantalla', async (_name, options, requests) => {
    server(options);
    await expect(save()).rejects.toMatchObject({ status: 401, code: SESSION_EXPIRED, message: SESSION_EXPIRED_MESSAGE });
    expect(events).toEqual([SESSION_EXPIRED_EVENT]);
    expect(calls).toHaveLength(requests);
  });

  it('en una pantalla sin barra lateral también se lee el aviso', async () => {
    g.window.location.pathname = '/portal/activar/';
    server({ refresh: 401 });
    await expect(save()).rejects.toMatchObject({ message: SESSION_EXPIRED_MESSAGE });
  });

  it('si al renovar la sesión es de otra persona, no se repite', async () => {
    noteOwner('marta', null);
    server({ me: 'otra' });
    void save();
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(calls.filter((call) => call === 'POST /patients')).toHaveLength(1);
    expect(calls).toContain('recargar');
  });

  it('un 403 de permisos sigue siendo un 403: ni se renueva ni se repite', async () => {
    g.fetch = async (url: string) => { calls.push(url); return json({ message: 'No tienes permiso' }, 403); };
    await expect(save()).rejects.toMatchObject({ status: 403, message: 'No tienes permiso' });
    expect(calls).toHaveLength(1);
  });
});

describe('portal', () => {
  let temporary: boolean;
  let allowed: boolean;
  let view: ReturnType<typeof mount>;
  const reset = jest.fn();
  const settle = async () => { await view.settle(); await view.settle(); };
  const submit = async () => { void view.find('form').props.onSubmit({ preventDefault: () => undefined, currentTarget: { reset } }); await settle(); };
  const press = async (label: string) => { view.find('button', (_p, text) => text === label).props.onClick(); await settle(); };
  const open = async () => {
    reset.mockClear(); allowed = false;
    g.window.location.pathname = '/portal/';
    g.fetch = async (url: string, init: RequestInit = {}) => {
      const path = url.replace(/^.*\/v1/, '');
      if (init.method) { calls.push(`${init.method} ${path}`); return allowed ? json({}, 201) : rejected(); }
      if (path === '/portal/dashboard') return json({ patient: { id: 'ana', firstName: 'Ana', lastName: 'Ficticia' }, accessorType: 'PATIENT', sessions: [], tasks: [{ id: 't1', title: 'Registro ficticio', status: 'PENDING', patientFeedback: '' }], consents: [], invoices: [], resources: [], mustChangePassword: temporary });
      if (path === '/portal/notifications') return json([{ id: 'n1', title: 'Aviso ficticio', body: 'Texto', status: 'SENT', createdAt: '2027-01-05T09:00:00.000Z' }]);
      return json({ id: 'c1', status: 'OPEN', patientCanReply: true, messages: [] });
    };
    view = mount(<PortalPage />);
    await settle();
  };

  it.each<[string, boolean, () => Promise<void>]>([
    ['mensaje', false, submit],
    ['guardar tarea', false, () => press('Guardar progreso')],
    ['entregar tarea', false, () => press('Entregar para revisión')],
    ['aviso leído', false, () => press('Marcar como leída')],
    ['cita', false, async () => { portalCreate('prof', '2027-01-05T09:00:00.000Z').catch(() => undefined); await settle(); }],
    ['contraseña temporal', true, submit],
  ])('%s: pide volver a entrar, con el enlace y sin borrar lo escrito', async (_name, temp, act) => {
    temporary = temp;
    await open();
    await act();
    expect(view.text()).toContain('Tienes que volver a entrar');
    expect(view.text()).not.toMatch(/CSRF/i);
    expect(view.find('a', (_p, text) => text.startsWith('Volver a entrar')).props).toMatchObject({ href: '/portal/login/', target: '_blank' });
    expect(reset).not.toHaveBeenCalled();
    expect(calls).toHaveLength(1); // no se insiste, y una tarea sin guardar no se entrega
  });

  it('tras volver a entrar en la otra pestaña, el mensaje sale', async () => {
    temporary = false;
    await open();
    await submit();
    allowed = true; cookies.portal_csrf_token = 'nueva';
    await press('Ya he entrado');
    await submit();
    expect(view.text()).toContain('Mensaje enviado');
    expect(reset).toHaveBeenCalledTimes(1);
  });

  it('un 403 con otro motivo se lee tal cual', async () => {
    temporary = false;
    await open();
    const get = g.fetch;
    g.fetch = async (url: string, init: RequestInit = {}) => (init.method ? json({ message: 'La conversación está cerrada' }, 403) : get(url, init));
    await submit();
    expect(view.text()).toContain('La conversación está cerrada');
    expect(view.text()).not.toContain('Tienes que volver a entrar');
  });
});
