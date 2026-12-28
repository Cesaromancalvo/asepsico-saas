import { afterEach, beforeEach, expect, it, jest } from '@jest/globals';
import type { ReactNode } from 'react';

/* Bandeja de Mensajes: es un listado, así que nunca enseña el texto de un mensaje. Datos ficticios. */

jest.mock('next/link', () => ({ __esModule: true, default: ({ children }: { children: ReactNode }) => children }));
jest.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams() }));
jest.mock('../components/Sidebar', () => ({ __esModule: true, default: () => null }));
const mockViewer = { userId: 't1', role: 'OWNER', isClinician: true };
jest.mock('../lib/clinical', () => ({ ...(jest.requireActual('../lib/clinical') as object), useViewer: () => mockViewer }));

import MessagesPage from '../app/messages/page';
import { mount } from './mini-render';

const g = globalThis as any;
const saved = { window: g.window, document: g.document, fetch: g.fetch };
let list: unknown[];
const base = { id: 'a', status: 'OPEN', patientCanReply: true, updatedAt: '2027-01-05T09:00:00.000Z', lastActivityAt: '2027-01-05T09:00:00.000Z', canReadMessages: true, unreadCount: 0, patient: { id: 'p', firstName: 'Ana', lastName: 'Ficticia' } };

beforeEach(() => {
  g.window = { location: { search: '', pathname: '/messages/' }, addEventListener: () => undefined, removeEventListener: () => undefined };
  g.document = { cookie: '' };
  // El hilo no responde: solo se prueba la lista.
  g.fetch = (url: string) => (/\/messages$/.test(url) ? Promise.resolve(new Response(JSON.stringify(list))) : new Promise(() => undefined));
});
afterEach(() => { Object.assign(g, saved); });

async function row(extra: object): Promise<string> {
  list = [{ ...base, ...extra }];
  const view = mount(<MessagesPage />);
  await view.settle();
  let text = '';
  view.find('button', (p, t) => { if (String(p.className).startsWith('conversation-row')) { text = t; return true; } return false; });
  return text;
}
const last = { id: 'm', senderType: 'PATIENT', createdAt: '2027-01-04T10:00:00.000Z' };

it('con la API actual (manda el texto) no lo enseña: dice quién, cuándo y cuántos sin leer', async () => {
  const text = await row({ unreadCount: 2, messages: [{ ...last, body: 'TEXTO-CLINICO' }] });
  expect(text).not.toContain('TEXTO-CLINICO');
  expect(text).toMatch(/Último mensaje del paciente.*4 ene 2027/);
  expect(text).toContain('2 sin leer');
});

it('cuando la API deje de mandar el texto, se ve igual', async () => {
  expect(await row({ messages: [last] })).toBe(await row({ messages: [{ ...last, body: 'TEXTO-CLINICO' }] }));
  expect(await row({ messages: [{ ...last, senderType: 'PROFESSIONAL' }] })).toContain('Último mensaje del profesional');
});

it.each([['sin la lista', undefined], ['con la lista vacía', []], ['con null', null]])('si no llega el último mensaje (%s), no afirma que no haya', async (_name, messages) => {
  const text = await row({ messages, unreadCount: 1 });
  expect(text).not.toContain('Sin mensajes');
  expect(text).toMatch(/Última actividad: 5 ene 2027/);
  expect(text).toContain('1 sin leer');
});

it('quien no trata al paciente solo ve metadatos', async () => {
  const text = await row({ canReadMessages: false, unreadCount: null, messages: [] });
  expect(text).toContain('Contenido reservado a su terapeuta');
  expect(text).not.toMatch(/sin leer|Último mensaje/);
});
