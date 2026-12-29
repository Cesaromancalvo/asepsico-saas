import { afterEach, beforeEach, expect, it, jest } from '@jest/globals';
import type { ReactNode } from 'react';

/* Portal: si en el mismo navegador entra otro paciente, nada de lo escrito sale a su nombre. Datos ficticios. */

jest.mock('next/navigation', () => ({ useRouter: () => ({ replace: () => undefined }) }));
jest.mock('next/link', () => ({ __esModule: true, default: ({ children }: { children: ReactNode }) => children }));
jest.mock('../components/PortalBooking', () => ({ __esModule: true, default: () => null }));

import PortalPage from '../app/portal/page';
import { portalCreate, portalOptions, portalRequests, portalSlots } from '../lib/booking-client';
import { resetSessionOwnerForTests } from '../lib/session-owner';
import { mount } from './mini-render';

const g = globalThis as any;
const saved = { window: g.window, document: g.document, fetch: g.fetch, FormData: g.FormData };
let session: { id: string; type: string; csrf: string; down?: boolean; gone?: boolean };
let sent: string[];
let asked: string[];
/** Lo que ocurre mientras la API contesta a un envío. */
let meanwhile: () => void;
let listeners: Record<string, () => void>;
let reload: jest.Mock;
let view: ReturnType<typeof mount>;
const task = { id: 't1', title: 'Registro ficticio', status: 'PENDING', patientFeedback: '' };

beforeEach(async () => {
  resetSessionOwnerForTests();
  session = { id: 'ana', type: 'PATIENT', csrf: 'c1' }; sent = []; asked = []; meanwhile = () => undefined; reload = jest.fn();
  g.window = { location: { pathname: '/portal/', reload }, addEventListener: (type: string, fn: () => void) => { listeners[type] = fn; }, removeEventListener: () => undefined, dispatchEvent: (event: Event) => { listeners[event.type]?.(); return true; } };
  listeners = {};
  g.document = { documentElement: { style: {} }, get cookie() { return `portal_csrf_token=${session.csrf}`; }, getElementById: () => ({ value: 'Escrito por Ana' }) };
  g.FormData = class { get() { return 'Escrito por Ana'; } };
  g.fetch = async (url: string, init: RequestInit = {}) => {
    const path = url.replace(/^.*\/v1/, '');
    if (init.method) { sent.push(`${init.method} ${path}`); meanwhile(); if (session.down) throw new TypeError('Failed to fetch'); if (session.gone) return new Response('{"message":"Unauthorized","statusCode":401}', { status: 401 }); return new Response('{}', { status: 201 }); }
    asked.push(path);
    if (path === '/portal/dashboard') return new Response(JSON.stringify({ patient: { id: session.id, firstName: 'P', lastName: 'F' }, accessorType: session.type, sessions: [], tasks: [task], consents: [], invoices: [], resources: [], mustChangePassword: false }));
    return new Response(JSON.stringify(path === '/portal/messages' ? { id: 'c1', status: 'OPEN', patientCanReply: true, messages: [] } : []));
  };
  view = mount(<PortalPage />);
  await view.settle();
});
afterEach(() => { Object.assign(g, saved); });

const sendMessage = async () => { void view.find('form').props.onSubmit({ preventDefault: () => undefined, currentTarget: { reset: () => undefined } }); await view.settle(); await view.settle(); };
const press = async (label: string) => { view.find('button', (_p, text) => text === label).props.onClick(); await view.settle(); await view.settle(); };

it.each([['otro paciente', { id: 'berta', type: 'PATIENT', csrf: 'c2' }], ['su tutor', { id: 'ana', type: 'GUARDIAN', csrf: 'c2' }]])('ha entrado %s: ni mensaje, ni tarea, ni cita; se recarga', async (_name, other) => {
  session = other;
  await sendMessage();
  await press('Guardar progreso');
  await press('Entregar para revisión');
  void portalCreate('prof', '2027-01-05T09:00:00.000Z');
  await view.settle();
  expect(sent).toEqual([]);
  expect(reload).toHaveBeenCalledTimes(1);
  expect(g.document.documentElement.style.visibility).toBe('hidden');
});

it('la misma persona vuelve a entrar en otra pestaña: el mensaje sale', async () => {
  session = { ...session, csrf: 'c2' };
  await sendMessage();
  expect(sent).toEqual(['POST /portal/messages']);
  expect(reload).not.toHaveBeenCalled();
});

it('sin conexión se dice, y una tarea no se entrega si su respuesta no se ha guardado', async () => {
  session.down = true;
  await press('Entregar para revisión');
  expect(sent).toEqual(['PATCH /portal/tasks/t1/progress']);
  expect(view.text()).toContain('Lo que has escrito sigue en pantalla');
});

it.each<[string, () => Promise<void>]>([
  ['mensaje', () => sendMessage()],
  ['tarea', () => press('Guardar progreso')],
  ['cita', async () => { portalCreate('prof', '2027-01-05T09:00:00.000Z').catch(() => undefined); await view.settle(); await view.settle(); }],
])('sesión anulada con la página abierta (%s): pide volver a entrar sin perder lo escrito', async (_name, act) => {
  const reset = jest.fn();
  session.gone = true;
  await act();
  void view.find('form').props.onSubmit({ preventDefault: () => undefined, currentTarget: { reset } });
  await view.settle(); await view.settle();
  expect(view.text()).toContain('Tienes que volver a entrar');
  expect(view.text()).not.toContain('Unauthorized');
  expect(view.find('a', (_p, text) => text.startsWith('Volver a entrar')).props).toMatchObject({ href: '/portal/login/', target: '_blank' });
  expect(reset).not.toHaveBeenCalled(); // la caja conserva el texto
  expect(view.find('textarea', (p) => p.name === 'body')).toBeTruthy();
  session = { ...session, gone: false, csrf: 'c2' }; // la misma persona ha vuelto a entrar
  await press('Ya he entrado');
  sent = [];
  await sendMessage();
  expect(sent).toEqual(['POST /portal/messages']);
  expect(view.text()).toContain('Mensaje enviado');
  expect(reload).not.toHaveBeenCalled();
});

it.each<[string, () => Promise<void>]>([
  ['un mensaje', () => sendMessage()],
  ['una tarea', () => press('Guardar progreso')],
])('entra otra persona mientras se envía %s: no se piden (ni se marcan como leídos) sus mensajes ni sus avisos', async (_name, act) => {
  asked = [];
  meanwhile = () => { session = { id: 'berta', type: 'PATIENT', csrf: 'c2' }; };
  await act();
  expect(sent).toHaveLength(1);
  expect(reload).toHaveBeenCalledTimes(1);
  expect(asked).toEqual(['/portal/dashboard']); // solo para saber de quién es la sesión
});

it('entra otra persona: tampoco se piden sus horas libres ni sus solicitudes de cita', async () => {
  asked = [];
  session = { id: 'berta', type: 'PATIENT', csrf: 'c2' };
  void portalOptions(); void portalRequests(); void portalSlots('prof');
  await view.settle(); await view.settle();
  expect(asked).toEqual(['/portal/dashboard']);
  expect(reload).toHaveBeenCalledTimes(1);
});
