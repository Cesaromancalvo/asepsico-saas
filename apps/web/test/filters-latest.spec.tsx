import { afterEach, describe, expect, it, jest } from '@jest/globals';
import type { ReactNode } from 'react';

/* Listados con filtro: solo cuenta el último filtro elegido. Datos ficticios. */

jest.mock('next/link', () => ({ __esModule: true, default: ({ children }: { children: ReactNode }) => children }));
jest.mock('../components/Sidebar', () => ({ __esModule: true, default: () => null }));
jest.mock('../components/LinkPatientDialog', () => ({ __esModule: true, default: () => null }));
jest.mock('../components/ActivationDialog', () => ({ __esModule: true, default: () => null }));
jest.mock('../components/RejectRequestDialog', () => ({ __esModule: true, default: () => null }));
jest.mock('../lib/environment', () => ({ ...(jest.requireActual('../lib/environment') as object), useTrialSpace: () => false, useIsDemoEnvironment: () => false }));
const mockViewer = { userId: 'a', role: 'OWNER', isClinician: true };
jest.mock('../lib/clinical', () => ({ ...(jest.requireActual('../lib/clinical') as object), useViewer: () => mockViewer }));

import RequestsPage from '../app/agenda/solicitudes/page';
import LibraryPage from '../app/library/page';
import PatientsPage from '../app/patients/page';
import PortalSignupsPage from '../app/portal-signups/page';
import { answer, open, pick, press, sent, startNetwork, stopNetwork } from './pending-requests';

const TEAM = { professionals: [{ id: 'a', name: 'Profesional A' }, { id: 'b', name: 'Profesional B' }] };
const team = (path: string) => (path.startsWith('/scheduling/professionals') ? TEAM : undefined);
afterEach(stopNetwork);

describe('listados con filtro', () => {
  it('Solicitudes: solo cuenta la última pestaña, también al terminar una acción', async () => {
    startNetwork();
    const request = (id: string, status: string, firstName: string) => ({ id, status, type: 'NEW', startsAt: '2027-03-10T09:00:00.000Z', endsAt: '2027-03-10T09:50:00.000Z', createdAt: '2027-01-05T09:00:00.000Z', expiresAt: '2027-01-12T09:00:00.000Z', session: null, patient: { id: 'p', firstName, lastName: 'F' }, therapist: { id: 'a', firstName: 'T', lastName: 'T' } });
    const view = await open(<RequestsPage />);
    await press('Respondidas');
    await answer('/requests', [request('1', 'PENDING', 'PENDIENTE')]);
    expect(view.text()).toContain('Cargando solicitudes');
    await answer('/requests', [request('2', 'APPROVED', 'RESPONDIDA')]);
    expect(view.text()).toContain('RESPONDIDA');
  });

  it('Altas del portal: solo cuenta el último profesional', async () => {
    const signup = (id: string, firstName: string) => ({ id, firstName, lastName: 'F', birthDate: '1990-01-01', email: 'x@example.test', professionalId: id, createdAt: '2027-01-05T09:00:00.000Z', expiresAt: '2027-02-05T09:00:00.000Z' });
    startNetwork(team);
    const view = await open(<PortalSignupsPage />);
    await answer('signup', []);
    pick('select', 'a'); await view.settle();
    pick('select', 'b'); await view.settle();
    await answer('=b', [signup('b', 'DE-B')]);
    await answer('=a', [signup('a', 'DE-A')]);
    expect(view.text()).toContain('DE-B');
    expect(view.text()).not.toContain('DE-A');
  });

  it('Altas del portal: rechazar y cambiar de filtro recarga el filtro que se ve', async () => {
    startNetwork(team);
    const view = await open(<PortalSignupsPage />);
    const signup = { id: 's', firstName: 'DE-TODOS', lastName: 'F', birthDate: '1990-01-01', email: 'x@example.test', professionalId: 'a', createdAt: '2027-01-05T09:00:00.000Z', expiresAt: '2027-02-05T09:00:00.000Z' };
    await answer('signup', [signup]);
    await press('Rechazar');
    try { await press('Sí, rechazar'); } catch { /* sin confirmación */ }
    pick('select', 'b'); await view.settle();
    await answer('=b', []);
    const write = [...sent('POST'), ...sent('DELETE'), ...sent('PATCH')][0];
    await answer(write.path, {}, 200, write.method);
    expect(sent().filter((c) => c.path.includes('signup')).at(-1)?.path).toContain('=b');
  });

  it('Pacientes: solo cuenta la última pestaña', async () => {
    startNetwork((path) => (path.startsWith('/clinical-processes') ? { data: [] } : undefined));
    const patients = (id: string, firstName: string, status: string) => ({ data: [{ id, firstName, lastName: 'F', status, summary: {} }], meta: { page: 1, pageSize: 50, total: 1, totalPages: 1 } });
    const view = await open(<PatientsPage />);
    view.find('button', (_p, text) => text === 'Pausados').props.onClick();
    await view.settle();
    await answer('status=PAUSED', patients('p2', 'PAUSADA', 'PAUSED'));
    await answer('status=ACTIVE', patients('p1', 'ACTIVA', 'ACTIVE'));
    expect(view.text()).toContain('PAUSADA');
    expect(view.text()).not.toContain('ACTIVA F');
  });

  it('Biblioteca: solo cuenta la última búsqueda', async () => {
    startNetwork((path) => (path.startsWith('/patients') ? { data: [] } : undefined));
    const resource = (title: string) => [{ id: title, title, description: '', type: 'LINK', category: 'OTHER', url: 'https://example.test', shares: [] }];
    const view = await open(<LibraryPage />);
    const isSearch = (p: Record<string, any>) => p.placeholder === 'Título del recurso';
    pick('input', 're', isSearch); await view.settle();
    pick('input', 'res', isSearch); await view.settle();
    await answer('q=res', resource('ULTIMA'));
    await answer('q=re', resource('PENULTIMA'));
    await answer('/resources', { message: 'FALLO-TARDIO' }, 500);
    expect(view.text()).toContain('ULTIMA');
    expect(view.text()).not.toContain('PENULTIMA');
    expect(view.text()).not.toContain('FALLO-TARDIO');
  });
});
