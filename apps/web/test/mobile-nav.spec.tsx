import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import type { ComponentProps, ReactNode } from 'react';

/* Móvil: con la barra, «Más», la campana y las iniciales, cada rol llega a lo mismo que en el ordenador. */

let mockPath = '/';
let mockViewer: any;
let mockTrial = false;
let mockPending = 0;
jest.mock('next/navigation', () => ({ usePathname: () => mockPath, useRouter: () => ({ push: () => undefined }) }));
jest.mock('next/link', () => ({ __esModule: true, default: ({ children, title: _title, ...props }: ComponentProps<'a'> & { children: ReactNode }) => <a {...props}>{children}</a> }));
const mockClose = jest.fn();
jest.mock('../components/NotificationBell', () => ({ BellButton: () => null, NotificationPanel: () => null, useNotificationBell: () => ({ open: false, close: mockClose }) }));
jest.mock('../lib/clinical', () => ({ ...(jest.requireActual('../lib/clinical') as object), useViewer: () => mockViewer }));
jest.mock('../lib/environment', () => ({ ...(jest.requireActual('../lib/environment') as object), useTrialSpace: () => mockTrial }));
jest.mock('../lib/booking-client', () => ({ ...(jest.requireActual('../lib/booking-client') as object), fetchPendingCount: async () => mockPending }));
jest.mock('../lib/platform-waitlist', () => ({ ...(jest.requireActual('../lib/platform-waitlist') as object), usePlatformAdmin: () => true }));

import Sidebar from '../components/Sidebar';
import { mount } from './mini-render';

const g = globalThis as any;
const saved = { window: g.window, document: g.document, fetch: g.fetch };
let onPending: () => void;
let onWidth: () => void;
let media: { matches: boolean };
let view: ReturnType<typeof mount>;

beforeEach(() => {
  mockPath = '/'; mockTrial = false; mockPending = 0; mockClose.mockClear();
  mockViewer = { userId: 'u', role: 'OWNER', firstName: 'Marta', lastName: 'Ficticia' };
  media = { matches: true };
  g.window = {
    location: { pathname: '/', search: '' }, setInterval: () => 0, clearInterval: () => undefined, dispatchEvent: () => true,
    matchMedia: (query: string) => (query.includes('min-width') ? { matches: false } : { get matches() { return media.matches; }, addEventListener: (_t: string, fn: () => void) => { onWidth = fn; }, removeEventListener: () => undefined }),
    addEventListener: (type: string, fn: () => void) => { if (type === 'asepsico:pending-requests') onPending = fn; }, removeEventListener: () => undefined,
  };
  g.document = { cookie: '', documentElement: { style: {} }, addEventListener: () => undefined, removeEventListener: () => undefined };
  g.fetch = async () => new Response('{}');
});
afterEach(() => { Object.assign(g, saved); });

type Node = { type: string; props: Record<string, any>; children: (Node | string)[] };
const links = (node: Node): Node[] => node.children.flatMap((child) => (typeof child === 'string' ? [] : [...(child.type === 'a' ? [child] : []), ...links(child)]));
const text = (node: Node | string): string => (typeof node === 'string' ? node : node.children.map(text).join(''));
const part = (type: string, className: string) => view.find(type, (p) => String(p.className).split(' ').includes(className)) as Node;
const names = (node: Node) => links(node).map(text);
const hrefs = (node: Node) => links(node).map((link) => link.props.href);
const more = () => part('button', 'mobile-nav-more');
const isOpen = () => links(part('dialog', 'mobile-more')).length > 0;
const press = async (node: Node) => { node.props.onClick({}); await view.settle(); };
async function show(role: string | null, path = '/') {
  mockViewer = role ? { userId: 'u', role, firstName: 'Marta', lastName: 'Ficticia' } : null;
  mockPath = path;
  view = mount(<Sidebar />);
  await view.settle();
}

const FULL = ['Solicitudes de cita', 'Altas del portal', 'QR de alta', 'Seguimiento', 'Biblioteca', 'GestiónCobros y pagos', 'Equipo', 'Datos y pilotoExportar datos'];
const ROLES: [string, string[], string[]][] = [
  ['OWNER', ['Mi jornada', 'Agenda', 'Pacientes', 'Mensajes'], FULL],
  ['ADMIN', ['Mi jornada', 'Agenda', 'Pacientes', 'Mensajes'], FULL],
  ['THERAPIST', ['Mi jornada', 'Agenda', 'Pacientes', 'Mensajes'], FULL.filter((name) => name !== 'Equipo')],
  ['ASSISTANT', ['Mi jornada', 'Agenda', 'Pacientes', 'Solicitudes'], FULL.filter((name) => !['Solicitudes de cita', 'QR de alta', 'Equipo'].includes(name))],
];

describe.each(ROLES)('%s', (role, bar, panel) => {
  it.each([false, true])('su barra y su «Más»; en total, lo mismo que en el ordenador (espacio de prueba: %s)', async (trial) => {
    mockTrial = trial;
    await show(role);
    expect(names(part('nav', 'mobile-nav'))).toEqual(bar);
    expect(isOpen()).toBe(false);
    await press(more());
    if (!trial) expect(names(part('dialog', 'mobile-more'))).toEqual(panel);
    const mobile = [...hrefs(part('nav', 'mobile-nav')), ...hrefs(part('dialog', 'mobile-more')), '/notifications', '/settings/security'];
    const desktop = hrefs(view.find('nav', (p) => p.className === 'sidebar-nav') as Node);
    expect([...mobile].sort()).toEqual([...desktop].sort());
  });

  it('«Mi cuenta» está en el menú de las iniciales', async () => {
    await show(role, '/settings/security');
    await press(part('button', 'mobile-account-button'));
    const link = links(part('div', 'mobile-account-panel'))[0];
    expect([text(link), link.props.href, link.props['aria-current']]).toEqual(['Mi cuenta', '/settings/security', 'page']);
  });
});

it('sin saber aún el rol no se adelanta el cuarto sitio', async () => {
  await show(null);
  expect(names(part('nav', 'mobile-nav'))).toEqual(['Mi jornada', 'Agenda', 'Pacientes']);
});

it('en un apartado de «Más», «Más» queda marcado y dentro la fila es la página actual; Agenda no', async () => {
  await show('OWNER', '/agenda/solicitudes');
  expect(more().props.className).toContain('is-current');
  expect(links(part('nav', 'mobile-nav')).filter((link) => link.props['aria-current'])).toEqual([]);
  await press(more());
  expect(links(part('dialog', 'mobile-more')).filter((link) => link.props['aria-current']).map(text)).toEqual(['Solicitudes de cita']);
  await show('OWNER', '/patients');
  expect(more().props.className).not.toContain('is-current');
});

it('las solicitudes pendientes salen en «Más» y dentro, y bajan sin recargar', async () => {
  mockPending = 2;
  await show('THERAPIST');
  expect(text(more())).toBe('Más2');
  expect(more().props['aria-label']).toBe('Más, 2 solicitudes de cita pendientes');
  await press(more());
  expect(names(part('dialog', 'mobile-more'))[0]).toBe('Solicitudes de cita2');
  mockPending = 1;
  onPending();
  await view.settle();
  expect(more().props['aria-label']).toBe('Más, 1 solicitud de cita pendiente');
  mockPending = 0;
  onPending();
  await view.settle();
  expect(text(more())).toBe('Más');
  mockPending = 120;
  onPending();
  await view.settle();
  expect(text(more())).toBe('Más99+');
});

it('recepción ve el número en «Solicitudes», no en «Más»', async () => {
  mockPending = 2;
  await show('ASSISTANT');
  const requests = links(part('nav', 'mobile-nav'))[3];
  expect([text(requests), requests.props['aria-label'], text(more())]).toEqual(['Solicitudes2', 'Solicitudes, 2 solicitudes de cita pendientes', 'Más']);
});

it('se cierra al elegir, con «Cerrar», tocando fuera, con Escape y al pasar de 700 px; al abrir cierra la campana', async () => {
  await show('OWNER');
  const dialog = () => part('dialog', 'mobile-more');
  const outside = {};
  for (const leave of [
    () => links(dialog())[0].props.onClick({}),
    () => part('button', 'mobile-more-close').props.onClick({}),
    () => dialog().props.onClick({ target: outside, currentTarget: outside }),
    () => dialog().props.onClose({}), // Escape: el navegador cierra el <dialog> y avisa
    () => { media.matches = false; onWidth(); media.matches = true; },
  ]) {
    await press(more());
    expect([isOpen(), more().props['aria-expanded']]).toEqual([true, true]);
    dialog().props.onClick({ target: {}, currentTarget: outside }); // tocar dentro no cierra
    await view.settle();
    expect(isOpen()).toBe(true);
    leave();
    await view.settle();
    expect([isOpen(), more().props['aria-expanded']]).toEqual([false, false]);
  }
  expect(mockClose).toHaveBeenCalledWith(false);
});

it('al cerrar, el foco vuelve a «Más» aunque el navegador no lo enfoque al pulsarlo (Safari)', async () => {
  const focus = jest.fn();
  mockViewer = { userId: 'u', role: 'OWNER', firstName: 'Marta', lastName: 'Ficticia' };
  view = mount(<Sidebar />, (type) => (type === 'button' ? { focus } : type === 'dialog' ? { open: false, showModal: () => undefined, close: () => undefined } : { focus: () => undefined }));
  await view.settle();
  await press(more());
  expect(focus).not.toHaveBeenCalled();
  part('dialog', 'mobile-more').props.onClose({});
  await view.settle();
  expect(focus).toHaveBeenCalledTimes(1);
});
