import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import type { PortalBookingOptionsContract } from '@asepsico/contracts';
import { BookingPanel, BookingPanelProps } from '../components/PortalBooking';
import RescheduleSessionForm from '../components/RescheduleSessionForm';
import { mount } from './mini-render';

/* Comportamiento real de los componentes (sin leer el fuente). Datos 100 % ficticios. */

const MAD = 'Europe/Madrid';
const NOW = new Date('2027-01-04T09:00:00.000Z');
const session = {
  id: 's1', seriesId: 'IDENTIFICADOR-INTERNO', status: 'SCHEDULED',
  startsAt: '2027-01-12T09:00:00.000Z', endsAt: '2027-01-12T09:50:00.000Z',
  therapist: { id: 't1', firstName: 'Marta', lastName: 'Ficticia' },
};
const scope = { seriesId: 'x', changeable: true, cancel: { count: 3, lastStartsAt: '2027-01-26T09:00:00.000Z' }, move: { count: 3, lastStartsAt: '2027-01-26T09:00:00.000Z', kept: [] } };
const conflict409 = {
  statusCode: 409, code: 'SERIES_CONFLICTS', message: 'x', movable: 2,
  conflicts: [{
    sessionId: 's2', current: { startsAt: '2027-01-19T09:00:00.000Z', endsAt: '2027-01-19T09:50:00.000Z' },
    target: { date: '2027-01-19', startsAt: '2027-01-19T11:00:00.000Z', endsAt: '2027-01-19T11:50:00.000Z', conflict: 'SESSION_OVERLAP' },
  }],
};
const moved = { seriesId: 'x', moved: [{ id: 's1', startsAt: '2027-01-12T11:00:00.000Z', endsAt: '2027-01-12T11:50:00.000Z' }], notMoved: [] };

describe('mover «Esta y las siguientes» tras un 409', () => {
  const original = globalThis.fetch;
  let sent: Record<string, unknown>[];
  let clock: number;

  beforeEach(() => {
    sent = [];
    clock = NOW.getTime();
    jest.spyOn(Date, 'now').mockImplementation(() => clock);
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      if (String(url).endsWith('/sessions/s1/series')) return new Response(JSON.stringify(scope), { status: 200 });
      if (!String(url).endsWith('/sessions/s1/series/reschedule')) throw new Error(`Petición inesperada: ${url}`);
      sent.push(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify(sent.length === 1 ? conflict409 : moved), { status: sent.length === 1 ? 409 : 200 });
    }) as unknown as typeof fetch;
  });
  afterEach(() => { globalThis.fetch = original; jest.restoreAllMocks(); });

  /** Formulario abierto, «Esta y las siguientes», las 12:00 y el primer guardado, que choca. */
  async function untilConflict() {
    const onSaved = jest.fn();
    const view = mount(<RescheduleSessionForm session={session} patientName="Lucía Inventada" onCancel={() => undefined} onSaved={onSaved} timeZone={MAD} now={NOW} />);
    await view.settle();
    view.change('input', (p) => p.value === 'following', 'following');
    view.change('input', (p) => p.name === 'time', '12:00');
    await view.submit();
    expect(sent).toEqual([{ startsAt: '2027-01-12T11:00:00.000Z', endsAt: '2027-01-12T11:50:00.000Z' }]);
    expect(view.text()).toContain('Todavía no se ha movido nada');
    expect(onSaved).not.toHaveBeenCalled();
    clock += 5_000; // ya no es la segunda pulsación de un doble clic
    return { view, onSaved };
  }

  it('cambiar la hora y guardar NO envía skipConflicts', async () => {
    const { view, onSaved } = await untilConflict();
    view.change('input', (p) => p.name === 'time', '13:00');
    expect(view.text()).not.toContain('Todavía no se ha movido nada');
    await view.submit();
    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual({ startsAt: '2027-01-12T12:00:00.000Z', endsAt: '2027-01-12T12:50:00.000Z' });
    expect(onSaved).toHaveBeenCalledTimes(1);
  });

  it('con la hora a medio escribir («112») no se mueve nada', async () => {
    const submit = jest.fn(async () => undefined);
    const view = mount(<RescheduleSessionForm session={{ ...session, seriesId: null }} patientName="Lucía Inventada" onCancel={() => undefined} onSaved={() => undefined} timeZone={MAD} now={NOW} submit={submit as any} />);
    view.change('input', (p) => p.name === 'time', '112');
    await view.submit();
    expect(submit).not.toHaveBeenCalled();
    expect(view.text()).toContain('Indica la nueva hora.');
    view.change('input', (p) => p.name === 'time', '1125');
    await view.submit();
    expect(submit).toHaveBeenCalledTimes(1);
  });

  it('control: aceptar la lista sin cambiar nada sí lo envía', async () => {
    const { view } = await untilConflict();
    expect(view.text()).toContain('Mover 2 citas y dejar 1 como está');
    await view.submit();
    expect(sent[1]).toMatchObject({ startsAt: '2027-01-12T11:00:00.000Z', skipConflicts: true });
  });

  it('una doble pulsación al guardar no acepta la lista', async () => {
    const { view } = await untilConflict();
    clock -= 4_900;
    await view.submit();
    expect(sent).toHaveLength(1);
  });
});

describe('BookingPanel cuando la reserva se desactiva con el portal abierto', () => {
  const noop = () => undefined;
  const ana = { id: 'th1', firstName: 'Ana', lastName: 'Ficticia' };
  const options = (canBook: boolean): PortalBookingOptionsContract => ({
    canBook, message: null, emergencyNotice: '', therapists: canBook ? [ana] : [],
    appointments: Array.from({ length: 7 }, (_, i) => ({ id: `a${i}`, startsAt: `2027-01-${12 + i}T09:00:00.000Z`, endsAt: `2027-01-${12 + i}T09:50:00.000Z`, therapist: ana, changeAllowed: true, hasPendingRequest: false })),
  });
  const slots = { therapist: ana, timeZone: MAD, slots: [] };
  const panel = (canBook: boolean): BookingPanelProps => ({
    options: options(canBook), requests: [], slots, slotsState: 'ready', therapistId: 'th1', busy: false, feedback: null, rescheduleOf: null,
    onTherapist: noop, onStartReschedule: noop, onStopReschedule: noop, onSubmitSlot: noop, onCancelAppointment: noop, onWithdraw: noop, onRetrySlots: noop, onDismissFeedback: noop,
  });

  it('canBook de true a false (y vuelta) no rompe la pantalla', () => {
    const view = mount(<BookingPanel {...panel(true)} />);
    expect(view.text()).toContain('Ver las 7 citas');
    view.update(<BookingPanel {...panel(false)} />);
    expect(view.text()).toBe('');
    view.update(<BookingPanel {...panel(true)} />);
    expect(view.text()).toContain('Ver las 7 citas');
  });
});
