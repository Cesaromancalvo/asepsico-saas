import { afterEach, beforeEach, expect, it, jest } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ReactNode } from 'react';

/* Móvil: el pie de la barra lateral (quién eres, condiciones nuevas y «Cerrar sesión») va en la barra superior. */

jest.mock('next/navigation', () => ({ usePathname: () => '/patients', useRouter: () => ({ push: () => undefined }) }));
jest.mock('next/link', () => ({ __esModule: true, default: ({ children, href }: { children: ReactNode; href: string }) => <a href={href}>{children}</a> }));
jest.mock('../components/NotificationBell', () => ({ BellButton: () => null, NotificationPanel: () => null, useNotificationBell: () => ({ open: false }) }));

import MobileAccount from '../components/MobileAccount';
import Sidebar from '../components/Sidebar';
import { resetSessionOwnerForTests } from '../lib/session-owner';
import { mount } from './mini-render';

const g = globalThis as any;
const saved = { window: g.window, document: g.document, fetch: g.fetch, BroadcastChannel: g.BroadcastChannel };
const location = { pathname: '/patients', search: '', href: '' };
let status: number;
let listeners: Record<string, (event: unknown) => void>;

beforeEach(() => {
  status = 503; listeners = {}; location.href = '';
  g.window = { location, matchMedia: () => undefined, addEventListener: () => undefined, removeEventListener: () => undefined, setInterval: () => 0, clearInterval: () => undefined, dispatchEvent: () => true };
  g.document = { cookie: '', documentElement: { style: {}, classList: { add: () => undefined, remove: () => undefined } }, addEventListener: (type: string, fn: (event: unknown) => void) => { listeners[type] = fn; }, removeEventListener: () => undefined };
  g.BroadcastChannel = undefined;
  g.fetch = async (url: string) => new Response('{}', { status: url.endsWith('/auth/logout') ? status : 200 });
});
afterEach(() => { resetSessionOwnerForTests(); Object.assign(g, saved); });

it('«Cerrar sesión» usa el mismo cierre: si falla se dice y no se va; al reintentar, se va', async () => {
  const view = mount(<Sidebar />);
  await view.settle();
  view.find('button', (p) => p.className === 'mobile-account-button').props.onClick();
  await view.settle();
  view.find('button', (p) => p.className === 'mobile-account-logout').props.onClick();
  await view.settle();
  expect(view.text()).toContain('No se ha podido cerrar la sesión. Vuelve a intentarlo.');
  expect(location.href).toBe('');
  status = 200;
  view.find('button', (_p, text) => text === 'Reintentar').props.onClick();
  await view.settle();
  expect(location.href).toBe('/login');
});

const account = (over = {}) => <MobileAccount name="Marta Ficticia" role="Titular" initials="MF" pathname="/" termsPending={false} onLogout={() => undefined} {...over} />;

it('plegado no enseña nada; al abrirlo dice quién eres y avisa de las condiciones pendientes', async () => {
  const view = mount(account({ termsPending: true }));
  expect(view.text()).toBe('MF');
  view.find('button').props.onClick();
  await view.settle();
  expect(view.text()).toContain('Marta Ficticia');
  expect(view.text()).toContain('Tienes condiciones nuevas pendientes de aceptar');
  expect(view.find('a').props.href).toBe('/terms');
});

it('se cierra con Escape, al tocar fuera y al cambiar de pantalla', async () => {
  const view = mount(account());
  const open = async () => { view.find('button').props.onClick(); await view.settle(); expect(view.text()).toContain('Cerrar sesión'); };
  for (const leave of [() => listeners.keydown({ key: 'Escape' }), () => listeners.mousedown({ target: {} }), () => view.update(account({ pathname: '/agenda' }))]) {
    await open();
    leave();
    await view.settle();
    expect(view.text()).toBe('MF');
  }
});

it('solo se ve a 700 px o menos, con botones de al menos 44 px', () => {
  const css = readFileSync(join(__dirname, '../app/staff-notifications.css'), 'utf8');
  expect(css).toContain('.mobile-topbar{display:none}');
  expect(css).toMatch(/\.mobile-account-button\{[^}]*width:44px;height:44px/);
  expect(css).toMatch(/\.mobile-account-logout\{[^}]*min-height:48px/);
});
