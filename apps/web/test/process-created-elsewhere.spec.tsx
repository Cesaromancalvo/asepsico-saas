import { afterEach, expect, it, jest } from '@jest/globals';
import type { ReactNode } from 'react';

/* Al crear un proceso y pasar a otro paciente antes de que responda, la web no vuelve sola al primero. */

const ANA = 'caaaaaaaaaaaaaaaaaaaaaaaa';
const BEA = 'cbbbbbbbbbbbbbbbbbbbbbbbb';
let mockQuery = '';
const mockPush = jest.fn();
const mockRouter = { push: mockPush };
jest.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams(mockQuery), usePathname: () => '/patients/view/process/', useRouter: () => mockRouter }));
jest.mock('next/link', () => ({ __esModule: true, default: ({ children }: { children: ReactNode }) => children }));
jest.mock('../components/Sidebar', () => ({ __esModule: true, default: () => null }));
let mockCreated: (process: { id: string }) => void = () => undefined;
jest.mock('../components/NewProcessForm', () => ({ __esModule: true, default: (props: { onCreated: typeof mockCreated }) => { mockCreated = props.onCreated; return null; } }));
const mockViewer = { userId: 't1', role: 'OWNER', isClinician: true };
jest.mock('../lib/clinical', () => ({ ...(jest.requireActual('../lib/clinical') as object), useViewer: () => mockViewer }));

import ProcessPage from '../app/patients/view/process/page';
import QueryIdGuard from '../components/QueryIdGuard';
import { mount } from './mini-render';

const g = globalThis as any;
const saved = { window: g.window, document: g.document, fetch: g.fetch };
afterEach(() => { Object.assign(g, saved); mockPush.mockClear(); });

it.each([['sigue en Ana', ANA, 1], ['ha pasado a Bea', BEA, 0]])('%s', async (_name, id, pushes) => {
  g.window = { location: { pathname: '/', search: '' }, addEventListener: () => undefined, removeEventListener: () => undefined };
  g.document = { cookie: '' };
  const process = (patientId: string) => ({ id: patientId, patientId, therapistId: 't1', title: 'Proceso', status: 'ACTIVE', canReadClinical: true, therapist: { id: 't1' } });
  g.fetch = async (url: string) => {
    const path = url.replace(/^.*\/v1/, '');
    const current = new URLSearchParams(mockQuery).get('id')!;
    return new Response(JSON.stringify(path.startsWith('/clinical-processes?') ? { data: [process(current)] } : path.startsWith('/clinical-processes/') ? process(current) : { id: current, firstName: 'P', lastName: 'F' }));
  };
  const page = () => <QueryIdGuard><ProcessPage /></QueryIdGuard>;
  mockQuery = `id=${ANA}&processId=${ANA}`;
  const view = mount(page());
  for (let i = 0; i < 4; i += 1) await view.settle();
  view.find('button', (_p, text) => text === 'Cerrar este proceso y abrir uno nuevo').props.onClick();
  await view.settle();
  const createdForAna = mockCreated;
  mockQuery = `id=${id}&processId=${id}`;
  view.update(page());
  await view.settle();
  createdForAna({ id: 'cnuevo' });
  expect(mockPush).toHaveBeenCalledTimes(pushes);
});
