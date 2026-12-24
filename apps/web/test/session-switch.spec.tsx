import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import type { ReactNode } from 'react';

/*
 * La pantalla REAL de la cita dentro de su guarda: al pasar de una cita a otra sin salir de la pantalla,
 * las notas de la primera no se ven ni se guardan en la segunda. Datos ficticios.
 */

const ANA = 'caaaaaaaaaaaaaaaaaaaaaaaa';
const BERTA = 'cbbbbbbbbbbbbbbbbbbbbbbbb';
const ANA_ANTERIOR = 'cdddddddddddddddddddddddd';
let mockId = '';
const mockViewer = { userId: 't1', role: 'THERAPIST', isClinician: true };
jest.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams(`id=${mockId}`), usePathname: () => '/agenda/session/', useRouter: () => ({ push: () => undefined }) }));
jest.mock('next/link', () => ({ __esModule: true, default: ({ children }: { children: ReactNode }) => children }));
jest.mock('../components/Sidebar', () => ({ __esModule: true, default: () => null }));
jest.mock('../components/SessionReminderNote', () => ({ __esModule: true, default: () => null }));
jest.mock('../lib/clinical', () => ({ ...(jest.requireActual('../lib/clinical') as object), useViewer: () => mockViewer }));

import SessionDetailPage from '../app/agenda/session/page';
import QueryIdGuard from '../components/QueryIdGuard';
import { answer, open, sent, startNetwork, stopNetwork } from './pending-requests';

const session = (id: string, firstName: string, notes: string) => ({
  id, notes, internalSummary: '', therapistId: 't1', startsAt: '2027-01-05T09:00:00.000Z', endsAt: '2027-01-05T09:50:00.000Z', status: 'SCHEDULED',
  patient: { id: `c${firstName.toLowerCase().padEnd(24, 'x')}`, firstName, lastName: 'Ficticia' },
  clinicalProcess: { id: 'ceeeeeeeeeeeeeeeeeeeeeeee', status: 'ACTIVE' },
});
const page = () => <QueryIdGuard><SessionDetailPage /></QueryIdGuard>;
let view: Awaited<ReturnType<typeof open>>;
let typed: string | null;

const start = async (id: string) => { mockId = id; view = await open(page()); };
const go = async (id: string) => { mockId = id; typed = null; view.update(page()); await view.settle(); };
const notes = () => view.find('textarea', (props) => props.name === 'notes').props.defaultValue as string;
const save = async () => { await view.submit(); return sent('PATCH').at(-1)!; };

beforeEach(() => {
  typed = null;
  startNetwork();
  // Lo que tendría el formulario: lo tecleado o, si no se ha tocado, lo que la pantalla puso en el campo.
  (globalThis as any).FormData = class { get(name: string) { return name === 'notes' ? typed ?? notes() : ''; } };
});
afterEach(stopNetwork);

describe('de una cita a otra sin salir de la pantalla', () => {
  it('la cita de Ana que llega tarde no sustituye a la de Berta, y se guarda la nota de Berta', async () => {
    await start(ANA);
    await go(BERTA);
    await answer(`/sessions/${BERTA}`, session(BERTA, 'Berta', 'Nota de Berta'));
    await answer(`/sessions/${ANA}`, session(ANA, 'Ana', 'Nota de Ana'));
    expect(view.text()).toContain('Berta Ficticia');
    expect(view.text()).not.toContain('Ana Ficticia');
    expect(await save()).toMatchObject({ path: `/sessions/${BERTA}/notes`, body: { notes: 'Nota de Berta' } });
  });

  it('guardar en Ana y pasar a Berta antes de la respuesta: la nota de Berta sigue siendo la suya', async () => {
    await start(ANA);
    await answer(`/sessions/${ANA}`, session(ANA, 'Ana', 'Nota de Ana'));
    typed = 'Nota nueva de Ana';
    expect(await save()).toMatchObject({ path: `/sessions/${ANA}/notes`, body: { notes: 'Nota nueva de Ana' } });
    await go(BERTA);
    await answer(`/sessions/${BERTA}`, session(BERTA, 'Berta', 'Nota de Berta'));
    await answer(`/sessions/${ANA}/notes`, session(ANA, 'Ana', 'Nota nueva de Ana'), 200, 'PATCH');
    expect(view.text()).toContain('Berta Ficticia');
    expect(view.text()).not.toContain('Sesión guardada.');
    expect(notes()).toBe('Nota de Berta');
    expect(await save()).toMatchObject({ path: `/sessions/${BERTA}/notes`, body: { notes: 'Nota de Berta' } });
  });

  it('«Abrir esa cita» y volver: tampoco se mezclan dos citas de la misma paciente', async () => {
    await start(ANA);
    await answer(`/sessions/${ANA}`, session(ANA, 'Ana', 'Nota de hoy'));
    await go(ANA_ANTERIOR);
    await go(ANA);
    await answer(`/sessions/${ANA}`, session(ANA, 'Ana', 'Nota de hoy'));
    await answer(`/sessions/${ANA_ANTERIOR}`, session(ANA_ANTERIOR, 'Ana', 'Nota antigua'));
    expect(notes()).toBe('Nota de hoy');
    expect(await save()).toMatchObject({ path: `/sessions/${ANA}/notes`, body: { notes: 'Nota de hoy' } });
  });
});
