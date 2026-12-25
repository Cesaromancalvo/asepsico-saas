import { afterEach, beforeEach, expect, it, jest } from '@jest/globals';
import type { ReactNode } from 'react';

/* Portal y área profesional abiertos en el mismo navegador: cada uno guarda con su cookie CSRF. */

jest.mock('next/navigation', () => ({ useRouter: () => ({ replace: () => undefined }) }));
jest.mock('next/link', () => ({ __esModule: true, default: ({ children }: { children: ReactNode }) => children }));
jest.mock('../components/PortalBooking', () => ({ __esModule: true, default: () => null }));

import PortalPage from '../app/portal/page';
import { api } from '../lib/api';
import { portalCreate } from '../lib/booking-client';
import { noteOwner, resetSessionOwnerForTests } from '../lib/session-owner';
import { mount } from './mini-render';

const g = globalThis as any;
const saved = { window: g.window, document: g.document, fetch: g.fetch, FormData: g.FormData };
let cookies: Record<string, string>;
let sent: string[];
/** Cuántas veces se había pedido el panel al salir la escritura. */
let dashboards: number;
let atWrite: number;

beforeEach(() => {
  resetSessionOwnerForTests();
  cookies = { csrf_token: 'equipo', portal_csrf_token: 'portal' }; sent = []; dashboards = 0; atWrite = 0;
  g.window = { location: { pathname: '/portal/', reload: () => { throw new Error('no debía recargar'); } }, addEventListener: () => undefined };
  g.document = { documentElement: { style: {} }, get cookie() { return Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join('; '); } };
  g.FormData = class { get() { return 'Texto ficticio'; } };
  g.fetch = async (url: string, init: RequestInit = {}) => {
    const path = url.replace(/^.*\/v1/, '');
    if (init.method && init.method !== 'GET') { atWrite = dashboards; sent.push(`${path} ${new Headers(init.headers).get('x-csrf-token')}`); return new Response('{}', { status: 201 }); }
    if (path === '/portal/dashboard') { dashboards += 1; return new Response(JSON.stringify({ patient: { id: 'ana', firstName: 'P', lastName: 'F' }, accessorType: 'PATIENT', sessions: [], tasks: [], consents: [], invoices: [], resources: [], mustChangePassword: false })); }
    return new Response(JSON.stringify(path === '/portal/messages' ? { id: 'c1', status: 'OPEN', patientCanReply: true, messages: [] } : []));
  };
});
afterEach(() => { Object.assign(g, saved); });

async function writeInPortal() {
  const view = mount(<PortalPage />);
  await view.settle();
  return { view, send: async () => { void view.find('form').props.onSubmit({ preventDefault: () => undefined, currentTarget: { reset: () => undefined } }); await view.settle(); } };
}

it('cerrar el área profesional no impide escribir ni pedir cita en el portal', async () => {
  const { view, send } = await writeInPortal();
  delete cookies.csrf_token;
  await send();
  void portalCreate('prof', '2027-01-05T09:00:00.000Z');
  await view.settle();
  expect(sent).toEqual(['/portal/messages portal', '/portal/booking/requests portal']);
});

it('cerrar el portal no impide guardar en el área profesional', async () => {
  noteOwner('marta', 'equipo');
  delete cookies.portal_csrf_token;
  await api('/patients', { method: 'POST', body: '{}' });
  expect(sent).toEqual(['/patients equipo']);
});

it('que el equipo renueve su sesión no hace volver a comprobar la del portal', async () => {
  const { send } = await writeInPortal();
  cookies.csrf_token = 'renovada';
  await send();
  expect(sent).toEqual(['/portal/messages portal']);
  expect(atWrite).toBe(1);
});

it('una sesión del portal anterior a la cookie propia sigue con la común', async () => {
  delete cookies.portal_csrf_token;
  const { send } = await writeInPortal();
  await send();
  expect(sent).toEqual(['/portal/messages equipo']);
});
