import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import UpcomingAppointments, { mentionsUpcoming } from '../components/PortalAppointments';
import { RepeatFields, SeriesPreviewPanel, SeriesResultDetails, SeriesScopeFields } from '../components/SessionSeries';
import { ApiError } from '../lib/api';
import {
  buildRecurrence, cancelledResult, cancelSeries, conflictRows, createdResult, DEFAULT_REPEAT, fetchSeriesScope,
  followingSummary, followingUnavailable, keptRows, moveAnywayLabel, movedResult, noDatesPreview, previewSeries, previewTitle,
  rescheduleSeries, seriesConflicts, seriesErrorField, seriesErrorMessage, SessionSeriesScope,
} from '../lib/session-series';
import { CANCEL_PATIENT_NOTICE } from '../lib/session-outcome';
import { changeLabel } from '../lib/staff-notifications';

/* Citas que se repiten. Datos 100 % ficticios. Enero de 2027 en Madrid = UTC+1. */
const MAD = 'Europe/Madrid';
const at = (day: string, hour = 9) => `${day}T${String(hour).padStart(2, '0')}:00:00.000Z`;
const slot = (id: string, day: string, hour = 9) => ({ id, startsAt: at(day, hour), endsAt: `${day}T${String(hour).padStart(2, '0')}:50:00.000Z` });
const free = (date: string) => ({ date, startsAt: at(date), endsAt: at(date, 10), conflict: null });
const busy = { ...free('2027-01-19'), conflict: 'SESSION_OVERLAP' as const };
const preview = { timeZone: MAD, total: 3, available: 2, dates: [free('2027-01-12'), busy, free('2027-01-26')] };
const apiError = (status: number, code?: string, body: Record<string, unknown> = {}) => {
  const error = new ApiError('mensaje de la API', status, code);
  error.body = body;
  return error;
};
const scope = (over: Partial<SessionSeriesScope> = {}): SessionSeriesScope => ({
  seriesId: 'IDENTIFICADOR-INTERNO', changeable: true,
  cancel: { count: 6, lastStartsAt: at('2027-03-02') },
  move: { count: 5, lastStartsAt: at('2027-03-02'), kept: [{ ...slot('s3', '2027-01-26', 15), reason: 'MOVED_SEPARATELY' }] },
  ...over,
});
const agenda = readFileSync(join(__dirname, '..', 'app/agenda/page.tsx'), 'utf8');

describe('«Repetir»: datos', () => {
  it('veces: de 2 a 26, enteras', () => {
    for (const count of ['', '1', '27', '2.5', 'x']) expect(buildRecurrence({ ...DEFAULT_REPEAT, count }, '2027-01-12')).toMatchObject({ field: 'count' });
    expect(buildRecurrence({ ...DEFAULT_REPEAT, count: '26' }, '2027-01-12')).toEqual({ recurrence: { frequency: 'WEEKLY', count: 26 } });
  });
  it('hasta una fecha: posterior a la primera; nunca viajan count y until a la vez', () => {
    const until = (day: string) => buildRecurrence({ frequency: 'BIWEEKLY', ends: 'UNTIL', count: '10', until: day }, '2027-01-12');
    expect(until('')).toMatchObject({ field: 'until' });
    expect(until('2027-01-12')).toMatchObject({ field: 'until' });
    expect(until('2027-03-30')).toEqual({ recurrence: { frequency: 'BIWEEKLY', until: '2027-03-30' } });
  });
  it('apagado por defecto: solo la casilla', () => {
    const fields = (enabled: boolean) => renderToStaticMarkup(<RepeatFields enabled={enabled} form={DEFAULT_REPEAT} onToggle={() => undefined} onChange={() => undefined} errorField={null} errorId="e" countRef={{ current: null }} untilRef={{ current: null }} />);
    expect(agenda).toContain('const [repeat, setRepeat] = useState(false)');
    expect(fields(false)).not.toContain('Frecuencia');
    expect(fields(true)).toContain('Cada dos semanas');
  });
});

describe('vista previa', () => {
  it('las que no se crean llevan texto, no solo color, y no se promete que la fecha esté libre', () => {
    const html = renderToStaticMarkup(<SeriesPreviewPanel preview={preview} headingRef={{ current: null }} />);
    expect(html).toContain('De 3 fechas, se crearán 2 citas. 1 no se creará');
    expect(html).toContain('martes 19 de enero de 2027, 10:00');
    expect(html).toContain('No se creará: ya hay otra cita a esa hora');
    expect(html).toContain('No miramos los bloqueos de su disponibilidad');
    expect(html).not.toMatch(/libre/i);
  });
  it('títulos en singular, plural y sin ninguna', () => {
    expect(previewTitle({ total: 10, available: 10 })).toBe('Se crearán 10 citas');
    expect(previewTitle({ total: 3, available: 1 })).toBe('De 3 fechas, se creará 1 cita. 2 no se crearán');
    expect(previewTitle({ total: 3, available: 0 })).toBe('No se puede crear ninguna de estas fechas');
  });
  it('si al crear ya no cabe ninguna, se enseñan las fechas del 409', () => {
    expect(noDatesPreview(apiError(409, 'NO_DATES_AVAILABLE', { skipped: [busy] }), MAD)).toEqual({ timeZone: MAD, total: 1, available: 0, dates: [busy] });
    expect(noDatesPreview(apiError(409, 'SERIES_CHANGED'), MAD)).toBeNull();
  });
});

describe('resultado: el del servidor', () => {
  it('alta: cuántas, cuáles no y por qué; sin decir que se ha avisado', () => {
    const result = createdResult('Lucía Inventada', { seriesId: 'IDENTIFICADOR-INTERNO', timeZone: MAD, requested: 3, created: [slot('a', '2027-01-12'), slot('b', '2027-01-26')], skipped: [busy] });
    expect(result.text).toBe('Se han creado 2 citas para Lucía Inventada: la primera, el martes 12 de enero de 2027 a las 10:00; la última, el martes 26 de enero de 2027. No hemos enviado ningún aviso al paciente: díselo tú.');
    const html = renderToStaticMarkup(<SeriesResultDetails result={result} />);
    expect(html).toContain('1 fecha no se ha creado:');
    expect(html).not.toContain('IDENTIFICADOR-INTERNO');
  });
  it('mover y cancelar conservan «avísale tú»', () => {
    const moved = movedResult('Lucía Inventada', { seriesId: 'x', moved: [slot('a', '2027-01-12', 10), slot('b', '2027-01-26', 10)], notMoved: [{ ...slot('c', '2027-01-19'), reason: 'SESSION_OVERLAP' }] }, MAD, CANCEL_PATIENT_NOTICE);
    expect(moved.text).toContain('Se han movido 2 citas de Lucía Inventada. La primera pasa al martes 12 de enero de 2027 a las 11:00.');
    expect(moved.rows[0].reason).toBe('a la hora nueva ya hay otra cita');
    expect(moved.listTitle).toBe('1 cita posterior se ha quedado como estaba:');
    const cancelled = cancelledResult('Lucía Inventada', { seriesId: 'x', cancelled: [slot('a', '2027-01-12'), slot('b', '2027-01-26')] }, MAD, CANCEL_PATIENT_NOTICE);
    expect(cancelled.text).toContain('Se han cancelado 2 citas de Lucía Inventada, desde el martes 12 de enero de 2027 hasta el martes 26 de enero de 2027.');
    for (const { text } of [moved, cancelled]) expect(text).toContain('avísale tú');
  });
});

describe('«Solo esta» o «Esta y las siguientes»', () => {
  const state = (value: SessionSeriesScope | null, failed = false) => ({ scope: value, loading: !value && !failed, failed, reload: () => undefined });
  const html = (action: 'move' | 'cancel', value: SessionSeriesScope | null, failed = false) =>
    renderToStaticMarkup(<SeriesScopeFields action={action} state={state(value, failed)} choice="following" onChoice={() => undefined} timeZone={MAD} professional="Marta Ficticia" />);

  it('dice cuántas, hasta cuándo y cuáles se quedan; sin el identificador', () => {
    expect(followingSummary(scope(), 'cancel', MAD)).toBe('Se cancelarán 6 citas, contando esta. La última es la del martes 2 de marzo de 2027 a las 10:00.');
    const move = html('move', scope());
    expect(move).toContain('Se moverán solo las citas que se repiten con Marta Ficticia.');
    expect(html('cancel', scope())).toContain('Se cancelarán solo las citas que se repiten con Marta Ficticia.');
    expect(move).not.toMatch(/otro profesional/);
    expect(move).toContain('Se moverán 5 citas');
    expect(move).toContain('1 cita posterior se queda como está:');
    expect(move).toContain('tiene un horario distinto al de las demás');
    expect(move).not.toContain('IDENTIFICADOR-INTERNO');
  });
  it('sin posteriores, sin recuento o si falla, «Esta y las siguientes» no se puede elegir', () => {
    const none = 'No hay citas posteriores con este profesional.';
    const last = scope({ cancel: { count: 1, lastStartsAt: null }, move: { count: 1, lastStartsAt: null, kept: [] } });
    for (const action of ['move', 'cancel'] as const) {
      expect(followingUnavailable(last, action)).toBe(none);
      expect(html(action, last)).toContain(none);
    }
    expect(followingUnavailable(scope({ move: { ...scope().move, count: 1 } }), 'move')).toBe('Las citas posteriores con este profesional tienen otro horario.');
    expect(followingUnavailable(scope({ changeable: false }), 'move')).toBe('Esta cita ya no está programada o ya ha empezado.');
    expect(html('cancel', null)).toMatch(/type="radio"[^>]*disabled=""[^>]*value="following"/);
    expect(html('cancel', null, true)).toContain('Volver a mirarlo');
  });
});

describe('errores', () => {
  const codes = ['INVALID_RECURRENCE', 'SERIES_TOO_LONG', 'NO_DATES_AVAILABLE', 'NOT_IN_SERIES', 'SERIES_CONFLICTS', 'SERIES_CHANGED', 'START_TOO_FAR'];
  it('cada código tiene texto propio y no insinúa notas', () => {
    for (const purpose of ['preview', 'create', 'move', 'cancel'] as const) {
      for (const code of codes) {
        expect(seriesErrorMessage(apiError(409, code), purpose)).not.toBe('mensaje de la API');
        expect(seriesErrorMessage(apiError(409, code), purpose)).not.toMatch(/nota|serie\b/i);
      }
    }
    expect(seriesErrorField(apiError(400, 'START_TOO_FAR'), 'COUNT')).toBe('startsAt');
    expect(seriesErrorField(apiError(400, 'SERIES_TOO_LONG'), 'UNTIL')).toBe('until');
  });
  it('límite de peticiones, validación técnica y red', () => {
    expect(seriesErrorMessage(apiError(429), 'move')).toBe('Has hecho muchos cambios seguidos. Espera un minuto y vuelve a intentarlo.');
    expect(seriesErrorMessage(apiError(400, undefined, { message: ['videoCallUrl must be a URL'] }), 'create')).toBe('No se han podido crear las citas. Revisa los datos y vuelve a intentarlo.');
    expect(seriesErrorMessage(apiError(400, undefined, { message: 'mensaje de la API' }), 'create')).toBe('mensaje de la API');
    expect(seriesErrorMessage(new TypeError('fetch'), 'create')).toContain('Míralo en la agenda antes de repetirlo');
  });
  it('choques al mover: solo fecha y motivo', () => {
    const found = seriesConflicts(apiError(409, 'SERIES_CONFLICTS', { movable: 5, conflicts: [{ sessionId: 's2', current: slot('s2', '2027-01-19'), target: { ...busy, startsAt: at('2027-01-19', 11) } }] }))!;
    expect(conflictRows(found.conflicts, MAD)).toEqual([{ key: 's2', label: 'martes 19 de enero de 2027, 10:00', reason: 'no puede pasar al martes 19 de enero de 2027 a las 12:00: ya hay otra cita a esa hora' }]);
    expect(moveAnywayLabel(found.movable, 1)).toBe('Mover 5 citas y dejar 1 como está');
    expect(seriesConflicts(apiError(409, 'SERIES_CHANGED'))).toBeNull();
    expect(keptRows([{ ...slot('z', '2027-07-06', 8), reason: 'TIME_DOES_NOT_EXIST' }], MAD)[0].label).toBe('martes 6 de julio de 2027, 10:00');
  });
});

describe('llamadas a la API', () => {
  const fetchMock = jest.fn<(url: string, init?: RequestInit) => Promise<Response>>();
  const original = globalThis.fetch;
  beforeEach(() => { fetchMock.mockReset().mockImplementation(async () => new Response('{}', { status: 200 })); globalThis.fetch = fetchMock as unknown as typeof fetch; });
  afterEach(() => { globalThis.fetch = original; });

  it('rutas, métodos y cuerpo del contrato', async () => {
    const range = { startsAt: at('2027-01-12'), endsAt: at('2027-01-12', 10) };
    await previewSeries({ patientId: 'p', ...range, recurrence: { frequency: 'WEEKLY', count: 2 } });
    await fetchSeriesScope('s1');
    await rescheduleSeries('s1', range);
    await cancelSeries('s1');
    const calls = fetchMock.mock.calls.map(([url, init]) => `${init?.method ?? 'GET'} ${url.split('/api/v1')[1]}`);
    expect(calls).toEqual(['POST /sessions/series/preview', 'GET /sessions/s1/series', 'PATCH /sessions/s1/series/reschedule', 'PATCH /sessions/s1/series/cancel']);
    expect(String(fetchMock.mock.calls[2][1]?.body)).not.toContain('skipConflicts');
    expect(fetchMock.mock.calls[3][1]?.body).toBeUndefined();
  });
  it('skipConflicts solo sale con la lista de choques en pantalla', () => {
    const form = readFileSync(join(__dirname, '..', 'components/RescheduleSessionForm.tsx'), 'utf8');
    expect(form.match(/skipConflicts: true/g)).toHaveLength(1);
    expect(form).toContain('conflicts ? { ...range, skipConflicts: true } : range');
  });
});

describe('avisos y portal', () => {
  it('la etiqueta del aviso va en plural si son varias citas', () => {
    expect(changeLabel({ change: 'RESCHEDULED_BY_STAFF', seriesCount: 4 })).toBe('Citas movidas');
    expect(changeLabel({ change: 'CANCELLED_BY_STAFF', seriesCount: 4 })).toBe('Citas canceladas');
    expect(changeLabel({ change: 'CANCELLED_BY_STAFF' })).toBe('Cita cancelada');
  });
  it('«Próximas citas»: las 5 primeras y un botón que dice cuántas hay; con 5 o menos, todas', () => {
    const list = (n: number) => renderToStaticMarkup(<UpcomingAppointments title={<h2>Próximas citas</h2>} typeLabel={() => 'Individual'} sessions={Array.from({ length: n }, (_, i) => ({ id: `s${i}`, startsAt: at('2027-01-12'), type: 'INDIVIDUAL' }))} />);
    expect(list(26).match(/portal-item/g)).toHaveLength(5);
    expect(list(26)).toMatch(/aria-expanded="false">Ver las 26 citas</);
    expect(list(5)).not.toContain('<button');
    expect(list(0)).toContain('Sin citas próximas');
    expect(mentionsUpcoming('Consulta las demás en «Próximas citas».')).toBe(true);
  });
});
