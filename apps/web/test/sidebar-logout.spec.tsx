import { afterEach, expect, it, jest } from '@jest/globals';
import type { ReactNode } from 'react';

/* «Cerrar sesión» con cambios sin guardar: si se cancela la salida, la pantalla sigue a la vista. */

jest.mock('next/navigation', () => ({ usePathname: () => '/agenda/disponibilidad', useRouter: () => ({ push: () => undefined }) }));
jest.mock('next/link', () => ({ __esModule: true, default: ({ children }: { children: ReactNode }) => children }));
jest.mock('../components/NotificationBell', () => ({ BellButton: () => null, NotificationPanel: () => null, useNotificationBell: () => ({ open: false }) }));

import Sidebar from '../components/Sidebar';
import { resetSessionOwnerForTests } from '../lib/session-owner';
import { mount } from './mini-render';

const g = globalThis as any;
const saved = { window: g.window, document: g.document, fetch: g.fetch, BroadcastChannel: g.BroadcastChannel };
afterEach(() => { resetSessionOwnerForTests(); Object.assign(g, saved); });

it('datos ocultos al cerrar; si se cancela la salida, vuelve a verse lo escrito', async () => {
  const listeners: Record<string, (event: { defaultPrevented: boolean }) => void> = {};
  const classes = new Set<string>();
  const location = { pathname: '/agenda/disponibilidad', search: '', href: '' };
  g.window = { location, matchMedia: () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined }), addEventListener: (type: string, fn: () => void) => { listeners[type] = fn; }, removeEventListener: () => undefined, setInterval: () => 0, clearInterval: () => undefined, dispatchEvent: () => true };
  g.document = { cookie: '', documentElement: { style: {}, classList: { add: (c: string) => classes.add(c), remove: (c: string) => classes.delete(c) } }, addEventListener: () => undefined, removeEventListener: () => undefined };
  g.BroadcastChannel = undefined;
  g.fetch = async () => new Response('{}');
  const view = mount(<Sidebar />);
  await view.settle();
  view.find('button', (_p, text) => text.includes('Cerrar sesión')).props.onClick();
  await view.settle();
  expect(location.href).toBe('/login'); // el navegador pregunta aquí si se sale; se puede cancelar
  expect([...classes]).toEqual(['logout-pending']);
  expect(g.document.documentElement.style.visibility).toBeUndefined();
  listeners.beforeunload({ defaultPrevented: true });
  await new Promise((resolve) => setTimeout(resolve, 550));
  await view.settle();
  expect([...classes]).toEqual([]);
  expect(view.text()).not.toContain('Sesión cerrada');
  listeners.pagehide({ defaultPrevented: false });
  expect(g.document.documentElement.style.visibility).toBe('hidden');
});
