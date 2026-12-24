import { afterEach, describe, expect, it, jest } from '@jest/globals';
import type { ReactNode } from 'react';

/* Portal, pedir cita: huecos y reserva son del profesional elegido. Datos ficticios. */

jest.mock('next/link', () => ({ __esModule: true, default: ({ children }: { children: ReactNode }) => children }));
jest.mock('../components/Sidebar', () => ({ __esModule: true, default: () => null }));

import PortalBooking from '../components/PortalBooking';
import { answer, open, pick, press, sent, startNetwork, stopNetwork } from './pending-requests';

afterEach(stopNetwork);

describe('Portal: pedir cita', () => {
  const therapists = [{ id: 'a', firstName: 'Ana', lastName: 'A' }, { id: 'b', firstName: 'Berta', lastName: 'B' }];
  const options = { canBook: true, therapists, appointments: [{ id: 's1', startsAt: '2027-02-01T09:00:00.000Z', endsAt: '2027-02-01T09:50:00.000Z', therapist: therapists[1], changeAllowed: true, hasPendingRequest: false }], emergencyNotice: '' };
  const slots = (day: string) => ({ timeZone: 'Europe/Madrid', slots: [{ startsAt: `2027-03-${day}T09:00:00.000Z`, endsAt: `2027-03-${day}T09:50:00.000Z` }] });
  const instant = (path: string, method: string) => (method !== 'GET' ? undefined : path.includes('options') ? options : path.includes('requests') ? [] : undefined);
  const choose = async (view: Awaited<ReturnType<typeof open>>, day: string) => {
    view.find('button', (p) => String(p.className).startsWith('bk-day') && p['aria-label'].includes(`${Number(day)} de marzo`)).props.onClick();
    await view.settle();
    view.find('button', (p) => String(p.className).startsWith('bk-time')).props.onClick();
    await view.settle();
  };
  const free = (view: Awaited<ReturnType<typeof open>>, day: string) => {
    try { return !view.find('button', (p) => String(p.className).startsWith('bk-day') && p['aria-label'].includes(`${Number(day)} de marzo`)).props.disabled; } catch { return false; }
  };

  it('los huecos y la reserva son del profesional elegido aunque el anterior conteste el último', async () => {
    startNetwork(instant);
    const view = await open(<PortalBooking />);
    pick('select', 'b');
    await view.settle();
    await answer('=b', slots('17'));
    await answer('=a', slots('10'));
    expect([free(view, '17'), free(view, '10')]).toEqual([true, false]);
    await choose(view, '17');
    await press('Enviar solicitud');
    expect(sent('POST').map((c) => c.body)).toEqual([expect.objectContaining({ therapistId: 'b', startsAt: '2027-03-17T09:00:00.000Z' })]);
  });

  it('al cambiar de profesional los huecos anteriores desaparecen en el mismo pintado', async () => {
    startNetwork(instant);
    const view = await open(<PortalBooking />);
    await answer('=a', slots('10'));
    expect(free(view, '10')).toBe(true);
    pick('select', 'b');
    expect(free(view, '10')).toBe(false);
    expect(view.text()).toContain('Buscando horas libres');
  });

  it('al empezar a cambiar una cita con B tampoco se ven los de A', async () => {
    startNetwork(instant);
    const view = await open(<PortalBooking />);
    await press('Pedir otro día u hora');
    await answer('=b', slots('17'));
    await answer('=a', slots('10'));
    expect([free(view, '17'), free(view, '10')]).toEqual([true, false]);
  });
});
