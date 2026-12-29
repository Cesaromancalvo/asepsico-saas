import { afterEach, beforeEach, expect, it, jest } from '@jest/globals';
import type { ReactNode } from 'react';

/* Mensajes del equipo y del portal: cada envío lleva su clave, y repetir el que no se pudo confirmar lleva la misma. Datos ficticios. */

jest.mock('next/link', () => ({ __esModule: true, default: ({ children }: { children: ReactNode }) => children }));
jest.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams(), useRouter: () => ({ replace: () => undefined }) }));
jest.mock('../components/Sidebar', () => ({ __esModule: true, default: () => null }));
jest.mock('../components/PortalBooking', () => ({ __esModule: true, default: () => null }));
const mockViewer = { userId: 't1', role: 'OWNER', isClinician: true };
jest.mock('../lib/clinical', () => ({ ...(jest.requireActual('../lib/clinical') as object), useViewer: () => mockViewer }));

import MessagesPage from '../app/messages/page';
import PortalPage from '../app/portal/page';
import { resetSessionOwnerForTests } from '../lib/session-owner';
import { mount } from './mini-render';

const g = globalThis as any;
const saved = { window: g.window, document: g.document, fetch: g.fetch, FormData: g.FormData };
let sent: { key: string | null; body: any }[];
let answer: () => Response;
let typed: string;
const row = { id: 'c1', status: 'OPEN', patientCanReply: true, updatedAt: '2027-01-05T09:00:00.000Z', canReadMessages: true, unreadCount: 0, messages: [], patient: { id: 'p1', firstName: 'Ana', lastName: 'Ficticia' } };
const saved201 = () => new Response('{}', { status: 201 });

beforeEach(() => {
  resetSessionOwnerForTests();
  sent = []; answer = saved201; typed = '';
  g.window = { location: { pathname: '/', search: '' }, history: { replaceState: () => undefined }, addEventListener: () => undefined, removeEventListener: () => undefined, dispatchEvent: () => true };
  g.document = { documentElement: { style: {} }, cookie: 'csrf_token=x; portal_csrf_token=y' };
  g.FormData = class { get() { return typed; } };
  g.fetch = async (url: string, init: RequestInit = {}) => {
    const path = url.replace(/^.*\/v1/, '');
    if (init.method === 'POST') { sent.push({ key: new Headers(init.headers).get('idempotency-key'), body: JSON.parse(String(init.body)) }); return answer(); }
    if (path === '/portal/dashboard') return new Response(JSON.stringify({ patient: { id: 'p1', firstName: 'Ana', lastName: 'Ficticia' }, accessorType: 'PATIENT', sessions: [], tasks: [], consents: [], invoices: [], resources: [], mustChangePassword: false }));
    if (path === '/messages') return new Response(JSON.stringify([row]));
    return new Response(JSON.stringify(/messages/.test(path) ? row : []));
  };
});
afterEach(() => { Object.assign(g, saved); });

it.each([['equipo', <MessagesPage key="m" />], ['portal', <PortalPage key="p" />]])('%s: misma clave al repetir lo no confirmado; otra si cambia el texto o ya se envió', async (area, page) => {
  const view = mount(page);
  await view.settle(); await view.settle();
  if (area === 'equipo') { view.find('button', (_p, text) => text.startsWith('Ana Ficticia')).props.onClick(); await view.settle(); await view.settle(); }
  const send = async (text: string) => {
    typed = text;
    if (area === 'equipo') { view.find('textarea').props.onChange({ target: { value: text }, currentTarget: { value: text } }); await view.settle(); }
    void view.find('form').props.onSubmit({ preventDefault: () => undefined, currentTarget: { reset: () => undefined } });
    await view.settle(); await view.settle();
  };
  answer = () => { throw new TypeError('Failed to fetch'); };
  await send('Hola'); await send('Hola'); await send('Hola otra vez');
  answer = saved201;
  await send('Hola otra vez'); await send('Hola otra vez');
  const keys = sent.map((s) => s.key);
  expect(sent.map((s) => s.body.body)).toEqual(['Hola', 'Hola', 'Hola otra vez', 'Hola otra vez', 'Hola otra vez']);
  for (const key of keys) expect(key).toMatch(/^[0-9a-f]{32}$/);
  expect([keys[1] === keys[0], keys[2] === keys[1], keys[3] === keys[2], keys[4] === keys[3]]).toEqual([true, false, true, false]);
  expect(sent.every((s) => !('idempotencyKey' in s.body))).toBe(true);
});
