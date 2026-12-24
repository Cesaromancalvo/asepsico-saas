import { afterEach, describe, expect, it, jest } from '@jest/globals';
import type { ReactNode } from 'react';

/* Disponibilidad: nunca se ven ni se guardan los horarios de otro profesional. Datos ficticios. */

jest.mock('next/link', () => ({ __esModule: true, default: ({ children }: { children: ReactNode }) => children }));
jest.mock('../components/Sidebar', () => ({ __esModule: true, default: () => null }));
jest.mock('../components/WeeklyWindows', () => ({ __esModule: true, default: ({ windows }: { windows: { startMinute: number }[] }) => `FRANJA-${windows.map((w) => w.startMinute).join()}` }));
jest.mock('../lib/environment', () => ({ ...(jest.requireActual('../lib/environment') as object), useTrialSpace: () => false, useIsDemoEnvironment: () => false }));
const mockViewer = { userId: 'a', role: 'OWNER', isClinician: true };
jest.mock('../lib/clinical', () => ({ ...(jest.requireActual('../lib/clinical') as object), useViewer: () => mockViewer }));

import AvailabilityPage from '../app/agenda/disponibilidad/page';
import { answer, open, pick, sent, startNetwork, stopNetwork } from './pending-requests';

const TEAM = { professionals: [{ id: 'a', name: 'Profesional A' }, { id: 'b', name: 'Profesional B' }] };
const team = (path: string) => (path.startsWith('/scheduling/professionals') ? TEAM : undefined);
afterEach(stopNetwork);

describe('Mi disponibilidad', () => {
  const schedule = (startMinute: number) => ({
    therapistId: 'x', timeZone: 'Europe/Madrid', blocks: [], windows: [{ weekday: 1, startMinute, endMinute: 900 }],
    settings: { sessionMinutes: 50, breakMinutes: 10, minNoticeHours: 24, maxHorizonDays: 28, cancelNoticeHours: 24, maxPendingPerPatient: 1, portalBookingEnabled: false },
  });

  it('con B elegido nunca se ven los horarios de A, ni al cambiar ni si A contesta el último', async () => {
    startNetwork(team);
    const view = await open(<AvailabilityPage />);
    pick('select', 'b');
    await view.settle();
    await answer('/b', schedule(600));
    await answer('/a', schedule(540));
    expect(view.text()).toContain('FRANJA-600');
    expect(view.text()).not.toContain('FRANJA-540');
  });

  it('el error tardío de A no tapa los horarios de B', async () => {
    startNetwork(team);
    const view = await open(<AvailabilityPage />);
    pick('select', 'b');
    await view.settle();
    await answer('/b', schedule(600));
    await answer('/a', { message: 'x' }, 403);
    expect(view.text()).toContain('FRANJA-600');
  });

  it('mientras se guarda A no se puede elegir B: la respuesta no puede acabar en otro', async () => {
    startNetwork(team);
    const view = await open(<AvailabilityPage />);
    await answer('/a', schedule(540));
    const chooser = () => view.find('select', (_p, text) => text.includes('Profesional B'));
    expect(chooser().props.disabled).toBeFalsy();
    view.find('select', (p) => p.value === 50).props.onChange({ target: { value: '60' } });
    await view.settle();
    void view.find('form', (_p, text) => text.includes('Guardar disponibilidad')).props.onSubmit({ preventDefault: () => undefined });
    await view.settle();
    expect(sent('PUT').map((c) => c.path)).toEqual(['/scheduling/availability/a']);
    expect(chooser().props.disabled).toBe(true);
  });
});
