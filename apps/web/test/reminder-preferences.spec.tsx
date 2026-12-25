import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, it, jest } from '@jest/globals';
import type { ReactNode } from 'react';

/* Avisos → recordatorios: solo se envía lo editable, aunque la API devuelva la fila entera. */

jest.mock('next/navigation', () => ({ useRouter: () => ({ push: () => undefined }) }));
jest.mock('next/link', () => ({ __esModule: true, default: ({ children }: { children: ReactNode }) => children }));
jest.mock('../components/Sidebar', () => ({ __esModule: true, default: () => null }));
jest.mock('../lib/environment', () => ({ ...(jest.requireActual('../lib/environment') as object), useTrialSpace: () => false }));
const mockViewer = { userId: 't1', role: 'OWNER', isClinician: true };
jest.mock('../lib/clinical', () => ({ ...(jest.requireActual('../lib/clinical') as object), useViewer: () => mockViewer }));

import NotificationsPage from '../app/notifications/page';
import { noteOwner, resetSessionOwnerForTests } from '../lib/session-owner';
import { mount } from './mini-render';

const g = globalThis as any;
const original = { window: g.window, document: g.document, fetch: g.fetch };
afterEach(() => { Object.assign(g, original); });

const EDITABLE = { appointmentReminders: true, taskReminders: true, consentReminders: false, invoiceReminders: true, emailEnabled: false, smsEnabled: false, reminderHoursBefore: 24 };
const ROW = { id: 'cpref', workspaceId: 'w1', userId: 't1', patientId: null, ...EDITABLE, createdAt: '2027-01-05T09:00:00.000Z', updatedAt: '2027-01-05T09:00:00.000Z' };

it('guardar por segunda vez envía exactamente los campos del DTO', async () => {
  const sent: unknown[] = [];
  let reject: Response | null = null;
  g.window = { dispatchEvent: () => true, addEventListener: () => undefined, removeEventListener: () => undefined };
  g.document = { cookie: '' };
  g.fetch = async (url: string, init: RequestInit = {}) => {
    if (init.method === 'PATCH') { sent.push(JSON.parse(String(init.body))); return reject ?? new Response(JSON.stringify(ROW)); }
    return new Response(JSON.stringify(url.endsWith('/preferences') ? ROW : []));
  };
  const view = mount(<NotificationsPage />);
  await view.settle();
  const save = async () => { view.find('button', (_p, text) => text.startsWith('Guardar')).props.onClick(); await view.settle(); };
  await save();
  expect(sent).toEqual([EDITABLE]);
  const dto = readFileSync(join(__dirname, '../../api/src/notifications/dto/notification.dto.ts'), 'utf8').split('class UpdateStaff')[0];
  expect(Object.keys(EDITABLE).sort()).toEqual([...dto.matchAll(/(\w+)\?:/g)].map((m) => m[1]).sort());
  expect(view.text()).toContain('Preferencias guardadas');
  reject = new Response('{}', { status: 500 });
  await save();
  expect(view.text()).toContain('No se han podido guardar los recordatorios. Tus cambios siguen en pantalla: vuelve a intentarlo.');
});

it('si en otra pestaña ha entrado otra persona, sus preferencias no se tocan', async () => {
  resetSessionOwnerForTests();
  const sent: string[] = []; const reload = jest.fn();
  g.window = { location: { pathname: '/notifications/', reload }, dispatchEvent: () => true, addEventListener: () => undefined, removeEventListener: () => undefined };
  g.document = { cookie: 'csrf_token=c1', documentElement: { style: {} } };
  g.fetch = async (url: string, init: RequestInit = {}) => {
    if (init.method) sent.push(url);
    return new Response(JSON.stringify(url.endsWith('/auth/me') ? { userId: 'otra' } : url.endsWith('/preferences') ? ROW : []));
  };
  noteOwner('t1', 'c1');
  const view = mount(<NotificationsPage />);
  await view.settle();
  g.document.cookie = 'csrf_token=c2';
  view.find('button', (_p, text) => text.startsWith('Guardar')).props.onClick();
  await view.settle();
  expect(sent).toEqual([]);
  expect(reload).toHaveBeenCalledTimes(1);
  resetSessionOwnerForTests();
});
