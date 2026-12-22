import { ValidationPipe } from '@nestjs/common';
import { renderAppointmentChange } from '../src/notifications/appointment-change-notice.util';
import { AGENDA_REPORT_ACTIONS, AGENDA_STEP_ACTIONS } from '../src/sample-data/activation-signals';
import { CreateSessionSeriesDto, RescheduleSessionSeriesDto } from '../src/sessions/dto/session-series.dto';
import { conflictOf, moveConflicts, seriesDates, shiftedDate } from '../src/sessions/session-series.util';
import { SESSION_BUSY_SELECT, SESSION_SUMMARY_SELECT } from '../src/sessions/session-view.util';

/** Citas periódicas: cálculo de fechas, choques y validación de entrada (sin BD). Datos ficticios. */
const TZ = 'Europe/Madrid';
const at = (iso: string, minutes = 50) => ({ startsAt: new Date(iso), endsAt: new Date(Date.parse(iso) + minutes * 60_000) });
const iso = (dates: { startsAt: Date | null }[]) => dates.map((d) => d.startsAt?.toISOString() ?? null);
const code = (fn: () => unknown) => { try { fn(); } catch (e: any) { return e.getResponse().code; } return null; };

describe('Fechas de la serie', () => {
  it('marzo: las 10:00 siguen siendo las 10:00 (de UTC+1 a UTC+2)', () => {
    const dates = seriesDates(at('2027-03-23T10:00:00+01:00'), { frequency: 'WEEKLY', count: 3 }, TZ);
    expect(iso(dates)).toEqual(['2027-03-23T09:00:00.000Z', '2027-03-30T08:00:00.000Z', '2027-04-06T08:00:00.000Z']);
    expect(dates.map((d) => d.date)).toEqual(['2027-03-23', '2027-03-30', '2027-04-06']);
    expect(dates.every((d) => d.endsAt!.getTime() - d.startsAt!.getTime() === 50 * 60_000)).toBe(true);
  });
  it('octubre, quincenal: las 10:00 siguen siendo las 10:00 (de UTC+2 a UTC+1)', () => {
    expect(iso(seriesDates(at('2027-10-19T10:00:00+02:00'), { frequency: 'BIWEEKLY', count: 3 }, TZ)))
      .toEqual(['2027-10-19T08:00:00.000Z', '2027-11-02T09:00:00.000Z', '2027-11-16T09:00:00.000Z']);
  });
  it('cerca de medianoche cuenta el día local, no el UTC', () => {
    const dates = seriesDates(at('2027-03-23T00:30:00+01:00'), { frequency: 'WEEKLY', count: 2 }, TZ);
    expect(dates.map((d) => d.date)).toEqual(['2027-03-23', '2027-03-30']);
    expect(iso(dates)).toEqual(['2027-03-22T23:30:00.000Z', '2027-03-29T22:30:00.000Z']);
  });
  it('una hora que no existe el día del cambio se marca, no se desplaza', () => {
    const dates = seriesDates(at('2027-03-21T02:30:00+01:00'), { frequency: 'WEEKLY', count: 3 }, TZ);
    expect(iso(dates)).toEqual(['2027-03-21T01:30:00.000Z', null, '2027-04-04T00:30:00.000Z']);
    expect(conflictOf(dates[1], [])).toBe('TIME_DOES_NOT_EXIST');
  });
  it('«hasta» incluye ese día y el tope es 26', () => {
    const first = at('2027-01-12T10:00:00+01:00');
    expect(seriesDates(first, { frequency: 'WEEKLY', until: '2027-01-26' }, TZ)).toHaveLength(3);
    expect(seriesDates(first, { frequency: 'WEEKLY', until: '2027-01-25' }, TZ)).toHaveLength(2);
    expect(seriesDates(first, { frequency: 'WEEKLY', until: '2027-07-06' }, TZ)).toHaveLength(26);
    expect(code(() => seriesDates(first, { frequency: 'WEEKLY', until: '2027-07-13' }, TZ))).toBe('SERIES_TOO_LONG');
    expect(code(() => seriesDates(first, { frequency: 'WEEKLY', count: 27 }, TZ))).toBe('SERIES_TOO_LONG');
  });
  it('ni las dos condiciones ni ninguna, ni una fecha límite sin repeticiones', () => {
    const first = at('2027-01-12T10:00:00+01:00');
    for (const r of [{}, { count: 3, until: '2027-03-01' }, { until: '2027-01-12' }, { until: '2026-12-01' }]) {
      expect(code(() => seriesDates(first, { frequency: 'WEEKLY', ...r }, TZ))).toBe('INVALID_RECURRENCE');
    }
  });
  it('mover: mismos días de desplazamiento y misma hora local, también al cruzar el cambio de hora', () => {
    const slot = new Date('2027-03-30T10:00:00+02:00');
    const moved = shiftedDate(slot, new Date('2027-03-23T10:00:00+01:00'), new Date('2027-03-24T17:00:00+01:00'), 50 * 60_000, TZ);
    expect(moved.startsAt!.toISOString()).toBe('2027-03-31T15:00:00.000Z');
  });
});

describe('Choques al mover en bloque', () => {
  const busy = (sessionId: string, start: string) => ({ ...at(start), reason: 'SESSION' as const, sessionId });
  const date = (start: string) => ({ date: start.slice(0, 10), ...at(start) });
  it('una semana más tarde: no chocan entre sí con los huecos que dejan', () => {
    const agenda = [busy('a', '2027-01-12T10:00:00Z'), busy('b', '2027-01-19T10:00:00Z')];
    expect(moveConflicts(new Map([['a', date('2027-01-19T10:00:00Z')], ['b', date('2027-01-26T10:00:00Z')]]), agenda).size).toBe(0);
  });
  it('la que se queda por un choque sigue ocupando su hueco para las demás', () => {
    const agenda = [busy('a', '2027-01-12T10:00:00Z'), busy('b', '2027-01-19T10:00:00Z'), busy('otra', '2027-01-26T10:00:00Z')];
    const conflicts = moveConflicts(new Map([['a', date('2027-01-19T10:00:00Z')], ['b', date('2027-01-26T10:00:00Z')]]), agenda);
    expect([...conflicts.keys()].sort()).toEqual(['a', 'b']);
  });
});

describe('Informe de activación', () => {
  it('cuenta la operación en bloque una vez: las entradas por cita quedan fuera', () => {
    for (const list of [AGENDA_STEP_ACTIONS, AGENDA_REPORT_ACTIONS]) expect(list.filter((a) => a.endsWith('_IN_SERIES'))).toEqual([]);
    expect(AGENDA_REPORT_ACTIONS).toEqual(expect.arrayContaining(['SESSION_SERIES_CREATED', 'SESSION_SERIES_RESCHEDULED', 'SESSION_SERIES_CANCELLED']));
  });
});

describe('Entrada y vistas', () => {
  const pipe = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true });
  const body = { patientId: 'p1', startsAt: '2027-01-12T10:00:00+01:00', endsAt: '2027-01-12T10:50:00+01:00', recurrence: { frequency: 'WEEKLY', count: 4 } };
  const parse = (value: unknown, metatype: any = CreateSessionSeriesDto) => pipe.transform(value, { type: 'body', metatype });
  it('acepta lo válido y rechaza notas, tope, frecuencia, campos ajenos y fechas sin zona', async () => {
    await expect(parse(body)).resolves.toMatchObject({ patientId: 'p1', recurrence: { count: 4 } });
    for (const bad of [
      { ...body, notes: 'texto' }, { ...body, workspaceId: 'otro' }, { ...body, seriesId: 'x' }, { ...body, startsAt: '2027-01-12T10:00:00' }, { ...body, recurrence: undefined },
      { ...body, videoCallUrl: 'http://ejemplo.test' },
      { ...body, recurrence: { frequency: 'WEEKLY', count: 27 } }, { ...body, recurrence: { frequency: 'WEEKLY', count: 1 } }, { ...body, recurrence: { frequency: 'DAILY', count: 3 } },
      { ...body, recurrence: { frequency: 'WEEKLY', until: '2027-02-30' } }, { ...body, recurrence: { frequency: 'WEEKLY', count: 3, otro: 1 } },
    ]) await expect(parse(bad)).rejects.toMatchObject({ status: 400 });
    await expect(parse({ startsAt: body.startsAt, endsAt: body.endsAt, notes: 'x' }, RescheduleSessionSeriesDto)).rejects.toMatchObject({ status: 400 });
  });
  it('seriesId es dato de agenda; la hora de pauta es interna y la cita ajena no lleva ninguno', () => {
    expect(SESSION_SUMMARY_SELECT).toHaveProperty('seriesId', true);
    expect(SESSION_SUMMARY_SELECT).not.toHaveProperty('seriesSlotAt');
    expect(SESSION_BUSY_SELECT).not.toHaveProperty('seriesId');
  });
  it('aviso al profesional: uno, con el total; el de una cita suelta no cambia', () => {
    const meta: any = { change: 'CANCELLED_BY_STAFF', from: { startsAt: '2027-01-12T09:00:00.000Z' }, to: null };
    expect(renderAppointmentChange(meta, 'Ana Ficticia', true, TZ)).toBe('Se ha cancelado tu cita con Ana Ficticia del martes 12 de enero, 10:00.');
    expect(renderAppointmentChange({ ...meta, seriesCount: 4 }, 'Ana Ficticia', true, TZ)).toBe('Se han cancelado tu cita con Ana Ficticia del martes 12 de enero, 10:00 y otras 3 de la serie.');
  });
});
