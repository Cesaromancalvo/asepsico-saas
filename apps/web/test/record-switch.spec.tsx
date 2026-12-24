import { afterEach, describe, expect, it, jest } from '@jest/globals';
import type { ReactNode } from 'react';

/* Pasar de un paciente a otro sin salir de la pantalla: nada del primero pasa al segundo. Datos ficticios. */

const A = 'caaaaaaaaaaaaaaaaaaaaaaaa';
const B = 'cbbbbbbbbbbbbbbbbbbbbbbbb';
let mockQuery = '';
let mockPath = '';
jest.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams(mockQuery), usePathname: () => mockPath, useRouter: () => ({ push: () => undefined }) }));
jest.mock('next/link', () => ({ __esModule: true, default: ({ children }: { children: ReactNode }) => children }));
jest.mock('../components/Sidebar', () => ({ __esModule: true, default: () => null }));

import PatientResourcesPage from '../app/patients/view/resources/page';
import QueryIdGuard from '../components/QueryIdGuard';
import { answer, open, sent, startNetwork, stopNetwork } from './pending-requests';

afterEach(stopNetwork);
const patient = (id: string, firstName: string) => ({ id, firstName, lastName: 'Ficticia' });
const RESOURCE = { id: 'r1', title: 'Guía ficticia', type: 'LINK', url: 'https://example.test', createdAt: '2027-01-05T09:00:00.000Z' };
const go = async (view: Awaited<ReturnType<typeof open>>, id: string) => {
  mockQuery = `id=${id}`;
  view.update(<QueryIdGuard><PatientResourcesPage /></QueryIdGuard>);
};

describe('de la ficha de Ana a la de Berta', () => {
  it('Ana desaparece en el mismo pintado, su respuesta tardía no vuelve y se comparte con quien se ve', async () => {
    startNetwork((path) => (path === '/resources' ? [RESOURCE] : path.endsWith('/resources') ? [] : undefined));
    mockPath = '/patients/view/resources/';
    mockQuery = `id=${A}`;
    const view = await open(<QueryIdGuard><PatientResourcesPage /></QueryIdGuard>);
    await go(view, B);
    await view.settle();
    await answer(`/patients/${B}`, patient(B, 'Berta'));
    await answer(`/patients/${A}`, patient(A, 'Ana'));
    expect(view.text()).toContain('Recursos de Berta');
    expect(view.text()).not.toContain('Ana');
    view.find('button', (_p, text) => text.startsWith('Compartir')).props.onClick();
    await view.settle();
    expect(sent('POST').map((c) => c.path)).toEqual([`/patients/${B}/resources/r1/share`]);
  });

  it('lo escrito a medias para Ana no aparece en la de Berta', async () => {
    let mounted = 0;
    const React = jest.requireActual('react') as typeof import('react');
    function Draft() { const [text, setText] = React.useState(''); React.useEffect(() => { mounted += 1; }, []); return <input value={text} onChange={(e) => setText(e.target.value)} />; }
    startNetwork();
    for (const [path, first, second] of [['/patients/view/plan/', `id=${A}`, `id=${B}`], ['/patients/view/process/', `id=${A}&processId=${A}`, `id=${A}&processId=${B}`], ['/agenda/session/', `id=${A}`, `id=${B}`]]) {
      mounted = 0; mockPath = path; mockQuery = first;
      const view = await open(<QueryIdGuard><Draft /></QueryIdGuard>);
      view.change('input', () => true, 'Para la primera');
      mockQuery = `${first}&tarea=x`; // otro parámetro no desmonta la pantalla
      view.update(<QueryIdGuard><Draft /></QueryIdGuard>);
      expect([mounted, view.find('input').props.value]).toEqual([1, 'Para la primera']);
      mockQuery = second;
      view.update(<QueryIdGuard><Draft /></QueryIdGuard>);
      expect([mounted, view.find('input').props.value]).toEqual([2, '']);
    }
  });
});
