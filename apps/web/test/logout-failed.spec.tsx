import { afterEach, beforeEach, expect, it, jest } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ReactElement, ReactNode } from 'react';

/* «Cerrar sesión» que no llega a cerrarla: datos ocultos, aviso con «Reintentar» y nada de ir a la entrada. */

const replace = jest.fn();
jest.mock('next/navigation', () => ({ usePathname: () => '/patients', useRouter: () => ({ push: () => undefined, replace }) }));
jest.mock('next/link', () => ({ __esModule: true, default: ({ children }: { children: ReactNode }) => children }));
jest.mock('../components/NotificationBell', () => ({ BellButton: () => null, NotificationPanel: () => null, useNotificationBell: () => ({ open: false }) }));
jest.mock('../components/PortalBooking', () => ({ __esModule: true, default: () => null }));

import PortalPage from '../app/portal/page';
import TermsPage from '../app/terms/page';
import Sidebar from '../components/Sidebar';
import { LOGOUT_TIMEOUT_MS } from '../components/useLogout';
import { resetSessionOwnerForTests } from '../lib/session-owner';
import { mount } from './mini-render';

const g = globalThis as any;
const saved = { window: g.window, document: g.document, fetch: g.fetch, BroadcastChannel: g.BroadcastChannel, setTimeout: g.setTimeout };
const FAILED = 'No se ha podido cerrar la sesión. Vuelve a intentarlo.';
let answer: () => Promise<Response>;
let logouts: number;
let announced: string[];
let session: number;
let mustChangePassword: boolean;
let classes: Set<string>;
let location: { pathname: string; search: string; href: string };

beforeEach(() => {
  logouts = 0; announced = []; session = 200; mustChangePassword = false; classes = new Set(); replace.mockClear();
  location = { pathname: '/patients', search: '', href: '' };
  g.window = { location, matchMedia: () => undefined, addEventListener: () => undefined, removeEventListener: () => undefined, setInterval: () => 0, clearInterval: () => undefined, dispatchEvent: () => true };
  g.document = { cookie: '', documentElement: { style: {}, classList: { add: (c: string) => classes.add(c), remove: (c: string) => classes.delete(c) } }, addEventListener: () => undefined, removeEventListener: () => undefined };
  g.BroadcastChannel = class { postMessage(area: string) { announced.push(area); } close() { /* nada */ } };
  g.fetch = async (url: string) => {
    if (url.endsWith('/auth/logout')) { logouts += 1; return answer(); }
    if (url.endsWith('/portal/dashboard')) return new Response(JSON.stringify({ patient: { id: 'ana', firstName: 'P', lastName: 'F' }, accessorType: 'PATIENT', sessions: [], tasks: [], consents: [], invoices: [], resources: [], mustChangePassword }), { status: session });
    if (url.endsWith('/legal/terms/status')) return new Response('{"acceptanceRequired":true,"canAccept":false,"pending":[]}');
    return new Response(url.includes('/portal/messages') ? 'null' : url.includes('/portal') ? '[]' : '{}');
  };
});
afterEach(() => { resetSessionOwnerForTests(); Object.assign(g, saved); });

const button = (view: ReturnType<typeof mount>, label: string) => view.find('button', (_p, text) => text.trim() === label);
const press = async (view: ReturnType<typeof mount>, label: string) => { button(view, label).props.onClick(); await view.settle(); };
const open = async (screen: ReactElement) => { const view = mount(screen); await view.settle(); return view; };

const staffWent = () => location.href || null;
const portalWent = () => (replace.mock.calls.at(-1)?.[0] as string | undefined) ?? null;
const screens: [string, () => ReactElement, () => string | null, string, string][] = [
  ['área profesional', () => <Sidebar />, staffWent, '/login', 'staff'],
  ['condiciones nuevas', () => <TermsPage />, staffWent, '/login', 'staff'],
  ['portal', () => <PortalPage />, portalWent, '/portal/login', 'portal'],
  ['contraseña temporal del portal', () => { mustChangePassword = true; return <PortalPage />; }, portalWent, '/portal/login', 'portal'],
];
const failures: [string, () => Promise<Response>, string][] = [
  ['503', async () => new Response('{}', { status: 503 }), 'Ha habido un problema en AsePsico'],
  ['sin conexión', async () => { throw new TypeError('Failed to fetch'); }, 'No hay conexión con AsePsico'],
];

it.each(screens.flatMap((s) => failures.map((f) => [s[0], f[0], s, f] as const)))('%s, %s: no se va, lo dice y oculta los datos; al reintentar bien, se va', async (_s, _f, [, screen, went, login, area], [, fail, reason]) => {
  answer = fail;
  const view = await open(screen());
  await press(view, 'Cerrar sesión');
  expect(view.text()).toContain(FAILED);
  expect(view.text()).toContain(reason);
  expect([...classes]).toEqual(['logout-pending']);
  expect([went(), announced]).toEqual([null, []]);

  await press(view, 'Reintentar');
  expect([logouts, went(), announced]).toEqual([2, null, []]);

  answer = async () => new Response('{}');
  await press(view, 'Reintentar');
  expect([logouts, went(), announced]).toEqual([3, login, [area]]);
  expect(view.text()).not.toContain(FAILED);
  expect([...classes]).toEqual(['logout-pending']); // hasta irse, los datos no reaparecen
});

it.each(screens)('%s: los datos se ocultan desde que se pulsa; si no hay respuesta, se avisa', async (_n, screen, went) => {
  answer = () => new Promise<Response>(() => undefined);
  let expire: () => void = () => undefined;
  const view = await open(screen());
  g.setTimeout = (fn: () => void, ms: number) => { if (ms === LOGOUT_TIMEOUT_MS) expire = fn; return 0; };
  const { onClick } = button(view, 'Cerrar sesión').props;
  onClick(); onClick(); // una doble pulsación envía un solo cierre
  await view.settle();
  expect(view.text()).toContain('Cerrando sesión…');
  expect([logouts, went(), ...classes]).toEqual([1, null, 'logout-pending']);
  expire();
  await view.settle();
  expect(view.text()).toContain(FAILED);
  expect(went()).toBeNull();
});

it('portal con la sesión ya caducada: no queda nada que cerrar y se va a la entrada', async () => {
  answer = async () => new Response('{}', { status: 403 });
  const view = await open(<PortalPage />);
  session = 401;
  await press(view, 'Cerrar sesión');
  expect(portalWent()).toBe('/portal/login');
});

it('con el aviso puesto, el CSS solo deja a la vista el aviso', () => {
  const css = readFileSync(join(__dirname, '../app/globals.css'), 'utf8');
  expect(css).toContain('.logout-pending body{visibility:hidden}');
  expect(css).toContain('.logout-pending .logout-notice{visibility:visible}');
});
