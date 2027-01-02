import { afterEach, expect, it, jest } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ComponentProps, ReactNode } from 'react';

/* «Plegar menú»: con la barra en iconos, el aviso de condiciones pendientes sigue a la vista y con nombre. */

jest.mock('next/navigation', () => ({ usePathname: () => '/', useRouter: () => ({ push: () => undefined }) }));
jest.mock('next/link', () => ({ __esModule: true, default: ({ children, ...props }: ComponentProps<'a'> & { children: ReactNode }) => <a {...props}>{children}</a> }));
jest.mock('../components/NotificationBell', () => ({ BellButton: () => null, NotificationPanel: () => null, useNotificationBell: () => ({ open: false, close: () => undefined }) }));
jest.mock('../components/MobileAccount', () => ({ __esModule: true, default: () => null, ACCOUNT_PATH: '/settings/security' }));
jest.mock('../lib/clinical', () => ({ ...(jest.requireActual('../lib/clinical') as object), useViewer: () => ({ userId: 'u', role: 'THERAPIST', firstName: 'Marta', lastName: 'Ficticia' }) }));
jest.mock('../lib/environment', () => ({ ...(jest.requireActual('../lib/environment') as object), useTrialSpace: () => false }));
jest.mock('../lib/booking-client', () => ({ ...(jest.requireActual('../lib/booking-client') as object), fetchPendingCount: async () => 0 }));
jest.mock('../lib/platform-waitlist', () => ({ ...(jest.requireActual('../lib/platform-waitlist') as object), usePlatformAdmin: () => false }));
jest.mock('../lib/legal', () => ({ ...(jest.requireActual('../lib/legal') as object), useTermsStatus: () => ({ acceptanceRequired: true }) }));

import Sidebar from '../components/Sidebar';
import { mount } from './mini-render';

const g = globalThis as any;
const saved = { window: g.window, document: g.document };
afterEach(() => { Object.assign(g, saved); });

it('plegada: las condiciones pendientes quedan como icono con nombre accesible; desplegada, con su texto', async () => {
  const attributes: Record<string, boolean> = {};
  g.window = { location: { pathname: '/', search: '' }, setInterval: () => 0, clearInterval: () => undefined, addEventListener: () => undefined, removeEventListener: () => undefined };
  g.document = { cookie: '', documentElement: { style: {}, toggleAttribute: (name: string, on: boolean) => { attributes[name] = on; } }, addEventListener: () => undefined, removeEventListener: () => undefined };
  const view = mount(<Sidebar />);
  await view.settle();
  const terms = () => view.find('a', (p) => p.href === '/terms');
  expect(terms().props['aria-label']).toBeUndefined();
  expect(view.text()).toContain('Tienes condiciones nuevas pendientes de aceptar. Revisar y aceptar');

  view.find('button', (_p, text) => text === 'Plegar menú').props.onClick();
  await view.settle();
  expect(attributes['data-menu-plegado']).toBe(true);
  expect(terms().props['aria-label']).toBe('Condiciones nuevas pendientes de aceptar: revisar y aceptar');
  expect(terms().props.title).toBe(terms().props['aria-label']);
  expect((terms().children[0] as { type: string }).type).toBe('svg');
});

it('ningún estilo oculta el aviso al plegar', () => {
  const css = readFileSync(join(__dirname, '..', 'app', 'mi-jornada.css'), 'utf8');
  const hidden = [...css.matchAll(/([^{}]+)\{[^}]*display:none/g)].flatMap((rule) => rule[1].split(',')).map((selector) => selector.trim());
  expect(hidden.filter((selector) => selector.endsWith('.sidebar-terms-notice'))).toEqual([]);
  expect(css).toContain('[data-menu-plegado] .sidebar .sidebar-terms-notice .ui-icon{display:block}');
});
