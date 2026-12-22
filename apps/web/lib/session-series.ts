/*
 * Citas que se repiten: alta con vista previa, y mover o cancelar «esta y las siguientes».
 *
 * Contrato: packages/contracts/src/session-series.ts. «Solo esta» no pasa por aquí: usa los
 * endpoints de siempre (PATCH /sessions/:id/reschedule y /close).
 *
 * Privacidad: solo fechas, horas y motivos de agenda. Los choques no se cruzan con la agenda para poner
 * nombres, y `seriesId` no se enseña ni sale en la URL o en los registros.
 */
import type {
  CreateSessionSeriesRequest,
  RescheduleSessionSeriesRequest,
  SessionSeriesCancelled,
  SessionSeriesConflictItem,
  SessionSeriesConflictReason,
  SessionSeriesCreated,
  SessionSeriesDate,
  SessionSeriesErrorCode,
  SessionSeriesFrequency,
  SessionSeriesKept,
  SessionSeriesKeptReason,
  SessionSeriesPreview,
  SessionSeriesRecurrence,
  SessionSeriesRescheduled,
  SessionSeriesScope,
} from '@asepsico/contracts';
import { SESSION_SERIES_MAX } from '@asepsico/contracts';
import { api, ApiError, SESSION_EXPIRED } from './api';
import { longDayLabel, timeLabel, zonedParts } from './booking';
import { rescheduleErrorMessage } from './reschedule';

export { SESSION_SERIES_MAX };
export type { SessionSeriesCancelled, SessionSeriesCreated, SessionSeriesPreview, SessionSeriesRescheduled, SessionSeriesScope };

const post = <T,>(path: string, body: unknown) => api<T>(path, { method: 'POST', body: JSON.stringify(body) });
const seriesPath = (sessionId: string) => `/sessions/${encodeURIComponent(sessionId)}/series`;

export const previewSeries = (body: CreateSessionSeriesRequest) => post<SessionSeriesPreview>('/sessions/series/preview', body);
export const createSeries = (body: CreateSessionSeriesRequest) => post<SessionSeriesCreated>('/sessions/series', body);
export const fetchSeriesScope = (sessionId: string) => api<SessionSeriesScope>(seriesPath(sessionId));
export const rescheduleSeries = (sessionId: string, body: RescheduleSessionSeriesRequest) =>
  api<SessionSeriesRescheduled>(`${seriesPath(sessionId)}/reschedule`, { method: 'PATCH', body: JSON.stringify(body) });
export const cancelSeries = (sessionId: string) => api<SessionSeriesCancelled>(`${seriesPath(sessionId)}/cancel`, { method: 'PATCH' });

/**
 * Tras pintar un botón que confirma algo en el sitio de otro (Ver las fechas → Crear), se ignoran los
 * clics durante este tiempo: el segundo clic de una doble pulsación no confirma sin leer.
 */
export const DOUBLE_CLICK_MS = 600;

/* ---------- Formulario «Repetir» ---------- */

export type RepeatForm = { frequency: SessionSeriesFrequency; ends: 'COUNT' | 'UNTIL'; count: string; until: string };
export type RepeatField = 'startsAt' | 'count' | 'until';
export const DEFAULT_REPEAT: RepeatForm = { frequency: 'WEEKLY', ends: 'COUNT', count: '10', until: '' };

/** Lo que se comprueba sin preguntar a la API. El máximo por fecha límite lo decide la API. */
export function buildRecurrence(form: RepeatForm, startDay: string): { recurrence: SessionSeriesRecurrence } | { error: string; field: RepeatField } {
  if (form.ends === 'COUNT') {
    const count = Number(form.count);
    if (!form.count.trim() || !Number.isInteger(count) || count < 2 || count > SESSION_SERIES_MAX) {
      return { error: `Escribe un número de citas entre 2 y ${SESSION_SERIES_MAX}.`, field: 'count' };
    }
    return { recurrence: { frequency: form.frequency, count } };
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(form.until)) return { error: 'Indica hasta qué fecha se repite la cita.', field: 'until' };
  if (form.until <= startDay) return { error: 'La fecha final tiene que ser posterior a la primera cita.', field: 'until' };
  return { recurrence: { frequency: form.frequency, until: form.until } };
}

/* ---------- Fechas y motivos ---------- */

/** «martes 12 de enero de 2027» a partir del día local de la consulta. */
export function seriesDayLabel(day: string): string {
  return `${longDayLabel(day)} de ${day.slice(0, 4)}`;
}

export const seriesDateLabel = (iso: string, timeZone: string) => seriesDayLabel(zonedParts(iso, timeZone).dateKey);
export const seriesDateTimeLabel = (iso: string, timeZone: string) => `${seriesDateLabel(iso, timeZone)} a las ${timeLabel(iso, timeZone)}`;

const REASON_TEXT: Record<SessionSeriesKeptReason, string> = {
  SESSION_OVERLAP: 'ya hay otra cita a esa hora',
  SLOT_NOT_AVAILABLE: 'hay una solicitud de cita pendiente a esa hora',
  TIME_DOES_NOT_EXIST: 'esa hora no existe ese día por el cambio de hora',
  // La API lo devuelve también para las citas que se dejaron como estaban al mover el resto.
  MOVED_SEPARATELY: 'tiene un horario distinto al de las demás',
};
/** Al mover: la fila enseña la hora que conserva la cita, y el choque es con la hora nueva. */
const NEW_TIME_REASON_TEXT: Record<SessionSeriesKeptReason, string> = {
  ...REASON_TEXT,
  SESSION_OVERLAP: 'a la hora nueva ya hay otra cita',
  SLOT_NOT_AVAILABLE: 'a la hora nueva hay una solicitud de cita pendiente',
  TIME_DOES_NOT_EXIST: 'la hora nueva no existe ese día por el cambio de hora',
};
export const reasonText = (reason: SessionSeriesKeptReason): string => REASON_TEXT[reason] ?? 'se queda en su hora';

/** Fila de una lista de fechas: día y hora, y por qué esa fecha es distinta (null = sin nada que decir). */
export type SeriesRow = { key: string; label: string; reason: string | null };

const dateRow = (date: SessionSeriesDate, timeZone: string, reason: string | null): SeriesRow => ({
  key: date.date,
  label: date.startsAt ? `${seriesDayLabel(date.date)}, ${timeLabel(date.startsAt, timeZone)}` : seriesDayLabel(date.date),
  reason,
});
export const skippedRows = (dates: SessionSeriesDate[], timeZone: string): SeriesRow[] =>
  dates.map((date) => dateRow(date, timeZone, date.conflict ? reasonText(date.conflict) : null));
export const keptRows = (kept: SessionSeriesKept[], timeZone: string): SeriesRow[] =>
  kept.map((row) => ({ key: row.id, label: `${seriesDateLabel(row.startsAt, timeZone)}, ${timeLabel(row.startsAt, timeZone)}`, reason: NEW_TIME_REASON_TEXT[row.reason] ?? 'se queda en su hora' }));

/** Al mover: la hora que conservaría cada cita que no cabe y qué se lo impide. */
export const conflictRows = (items: SessionSeriesConflictItem[], timeZone: string): SeriesRow[] =>
  items.map((item) => ({
    key: item.sessionId,
    label: `${seriesDateLabel(item.current.startsAt, timeZone)}, ${timeLabel(item.current.startsAt, timeZone)}`,
    reason: `no puede pasar al ${item.target.startsAt ? seriesDateTimeLabel(item.target.startsAt, timeZone) : seriesDayLabel(item.target.date)}: ${reasonText((item.target.conflict ?? 'SESSION_OVERLAP') as SessionSeriesConflictReason)}`,
  }));

/* ---------- Textos con recuento ---------- */

export const countCitas = (n: number) => `${n} ${n === 1 ? 'cita' : 'citas'}`;

/** Qué se mira y qué no: los bloqueos de disponibilidad (vacaciones) no se comprueban. */
export const PREVIEW_SCOPE_NOTE =
  'Miramos si a esa hora hay otra cita del profesional o una solicitud pendiente. No miramos los bloqueos de su disponibilidad, como las vacaciones: compruébalos tú.';
export const NO_REPLACEMENT_NOTE = 'Las fechas que no se crean no se sustituyen por otras más adelante.';

export function previewTitle(preview: Pick<SessionSeriesPreview, 'total' | 'available'>): string {
  const missing = preview.total - preview.available;
  if (preview.available === 0) return 'No se puede crear ninguna de estas fechas';
  if (!missing) return `Se ${preview.available === 1 ? 'creará' : 'crearán'} ${countCitas(preview.available)}`;
  return `De ${preview.total} fechas, se ${preview.available === 1 ? 'creará' : 'crearán'} ${countCitas(preview.available)}. ${missing} no se ${missing === 1 ? 'creará' : 'crearán'}`;
}

/** Resultado de una operación, para el aviso de la agenda y de la ficha de la cita. */
export type SeriesResult = { text: string; listTitle: string; rows: SeriesRow[] };

export function createdResult(patientName: string, result: SessionSeriesCreated): SeriesResult {
  const { created, skipped, timeZone } = result;
  const n = created.length;
  const first = created[0];
  const last = created[n - 1];
  const when = n === 1
    ? `el ${seriesDateTimeLabel(first.startsAt, timeZone)}`
    : `la primera, el ${seriesDateTimeLabel(first.startsAt, timeZone)}; la última, el ${seriesDateLabel(last.startsAt, timeZone)}`;
  return {
    text: `${n === 1 ? 'Se ha creado' : 'Se han creado'} ${countCitas(n)} para ${patientName}${n === 1 ? ', ' : ': '}${when}. No hemos enviado ningún aviso al paciente: díselo tú.`,
    listTitle: skipped.length === 1 ? '1 fecha no se ha creado:' : `${skipped.length} fechas no se han creado:`,
    rows: skippedRows(skipped, timeZone),
  };
}

const keptTitle = (n: number) => (n === 1 ? '1 cita posterior se ha quedado como estaba:' : `${n} citas posteriores se han quedado como estaban:`);

export function cancelledResult(patientName: string, result: SessionSeriesCancelled, timeZone: string, patientNotice: string): SeriesResult {
  const n = result.cancelled.length;
  const [first, last] = [result.cancelled[0], result.cancelled[n - 1]];
  const when = n === 1 ? `la del ${seriesDateTimeLabel(first.startsAt, timeZone)}` : `desde el ${seriesDateLabel(first.startsAt, timeZone)} hasta el ${seriesDateLabel(last.startsAt, timeZone)}`;
  return { text: `${n === 1 ? 'Se ha cancelado' : 'Se han cancelado'} ${countCitas(n)} de ${patientName}, ${when}. ${patientNotice}`, listTitle: '', rows: [] };
}

export function movedResult(patientName: string, result: SessionSeriesRescheduled, timeZone: string, patientNotice: string): SeriesResult {
  const n = result.moved.length;
  const first = seriesDateTimeLabel(result.moved[0].startsAt, timeZone);
  return {
    text: n === 1
      ? `Se ha movido 1 cita de ${patientName} al ${first}. Si había solicitudes pendientes del paciente sobre ella, se han cerrado. ${patientNotice}`
      : `Se han movido ${countCitas(n)} de ${patientName}. La primera pasa al ${first}. Si había solicitudes pendientes del paciente sobre ellas, se han cerrado. ${patientNotice}`,
    listTitle: keptTitle(result.notMoved.length),
    rows: keptRows(result.notMoved, timeZone),
  };
}

/* ---------- «Solo esta» o «Esta y las siguientes» ---------- */

export type SeriesAction = 'move' | 'cancel';
export type SeriesChoice = 'one' | 'following';

/**
 * ¿Se puede elegir «Esta y las siguientes»? Si no, por qué. Textos fijos y siempre «con este
 * profesional»: la API solo cuenta las suyas, y no se dice si hay otras.
 */
export function followingUnavailable(scope: SessionSeriesScope, action: SeriesAction): string | null {
  if (!scope.changeable) return 'Esta cita ya no está programada o ya ha empezado.';
  if (scope[action].count > 1) return null;
  return action === 'move' && scope.move.kept.length 
    ? 'Las citas posteriores con este profesional tienen otro horario.'
    : 'No hay citas posteriores con este profesional.';
}

/**
 * Alcance por profesional, siempre a la vista antes de confirmar (condición de Argos). Nunca se dice si
 * hay citas con otra persona: revelaría agenda ajena.
 */
export const professionalScopeText = (action: SeriesAction, professional: string) =>
  `Se ${action === 'move' ? 'moverán' : 'cancelarán'} solo las citas que se repiten con ${professional}.`;

/** Nombre del profesional de la cita (dato de agenda) o un genérico si no llega. */
export function professionalName(therapist?: { firstName?: string | null; lastName?: string | null } | null): string {
  return [therapist?.firstName, therapist?.lastName].filter(Boolean).join(' ').trim() || 'el profesional de esta cita';
}

/** «Se cancelarán 6 citas, contando esta. La última es la del martes 2 de marzo de 2027 a las 10:00.» */
export function followingSummary(scope: SessionSeriesScope, action: SeriesAction, timeZone: string): string {
  const { count, lastStartsAt } = scope[action];
  const last = lastStartsAt ? ` La última es la del ${seriesDateTimeLabel(lastStartsAt, timeZone)}.` : '';
  if (action === 'cancel') return `Se cancelarán ${countCitas(count)}, contando esta.${last}`;
  return `Se moverán ${countCitas(count)}, contando esta.${last} Las siguientes cambian los mismos días que esta y pasan a la misma hora.`;
}

export const followingKeptTitle = (n: number) => (n === 1 ? '1 cita posterior se queda como está:' : `${n} citas posteriores se quedan como están:`);

/** Botón para seguir adelante cuando algunas no caben: «Mover 5 citas y dejar 1 como está». */
export const moveAnywayLabel = (movable: number, conflicts: number) =>
  `Mover ${countCitas(movable)} y dejar ${conflicts} como ${conflicts === 1 ? 'está' : 'están'}`;

/* ---------- Errores ---------- */

type Purpose = 'preview' | 'create' | 'move' | 'cancel';
type SeriesOnlyCode = 'INVALID_RECURRENCE' | 'SERIES_TOO_LONG' | 'NO_DATES_AVAILABLE' | 'NOT_IN_SERIES' | 'SERIES_CONFLICTS' | 'SERIES_CHANGED' | 'START_TOO_FAR';

const SERIES_ERRORS: Record<SeriesOnlyCode, string> = {
  INVALID_RECURRENCE: 'Con esa fecha final la cita no llega a repetirse. Elige una fecha posterior.',
  SERIES_TOO_LONG: `Se pueden crear como máximo ${SESSION_SERIES_MAX} citas de una vez. Elige una fecha final más cercana.`,
  NO_DATES_AVAILABLE: 'No se ha creado ninguna cita: ninguna de las fechas se puede crear. Prueba con otro día u otra hora.',
  NOT_IN_SERIES: 'Esta cita no se repite. Elige «Solo esta».',
  SERIES_CONFLICTS: 'Algunas de las citas siguientes no caben en el nuevo horario. No se ha movido ninguna.',
  START_TOO_FAR: 'Esa fecha está a más de dos años vista. Revisa el año.',
  SERIES_CHANGED: 'Las citas han cambiado mientras se guardaba y no se ha aplicado nada. Revisa los datos y vuelve a intentarlo.',
};

const CANCEL_ERRORS: Partial<Record<SessionSeriesErrorCode, string>> = {
  NOT_OWN_SESSION: 'Solo puedes cancelar tus propias citas.',
  SESSION_NOT_SCHEDULED: 'Esta cita ya está cerrada o cancelada.',
  SESSION_ALREADY_STARTED: 'Esta cita ya ha empezado, así que no se puede cancelar junto con las siguientes.',
};
const CREATE_ERRORS: Partial<Record<SessionSeriesErrorCode, string>> = {
  START_IN_PAST: 'La primera cita tiene que ser en el futuro. Cambia la fecha o la hora de inicio.',
  INVALID_RANGE: 'La fecha, la hora o la duración no son válidas.',
};

const NETWORK_ERROR: Record<Purpose, string> = {
  preview: 'No hemos podido mirar las fechas. Revisa tu conexión y vuelve a intentarlo.',
  create: 'Se ha perdido la conexión y no sabemos si las citas se han creado. Míralo en la agenda antes de repetirlo.',
  move: 'Se ha perdido la conexión y no sabemos si las citas se han movido. Míralo en la agenda antes de repetirlo.',
  cancel: 'Se ha perdido la conexión y no sabemos si las citas se han cancelado. Míralo en la agenda antes de repetirlo.',
};

export function seriesErrorMessage(err: unknown, purpose: Purpose): string {
  if (!(err instanceof ApiError)) return NETWORK_ERROR[purpose];
  const code = err.code as SessionSeriesErrorCode | undefined;
  if (err.code === SESSION_EXPIRED) return err.message;
  if (err.status === 429) return 'Has hecho muchos cambios seguidos. Espera un minuto y vuelve a intentarlo.';
  if (code && code in SERIES_ERRORS) return SERIES_ERRORS[code as SeriesOnlyCode];
  if (purpose === 'move') return rescheduleErrorMessage(err);
  const own = code ? (purpose === 'cancel' ? CANCEL_ERRORS : CREATE_ERRORS)[code] : undefined;
  if (own) return own;
  if (purpose === 'cancel') {
    return err.status === 404 ? 'Esta cita ya no existe. Recarga la agenda.' : 'No se han podido cancelar las citas. Vuelve a intentarlo.';
  }
  // Reglas de alta (paciente archivado, varios procesos…): la API las explica en español y con un solo
  // texto, igual que al crear una cita suelta. Los errores de validación llegan como lista técnica.
  if (err.status < 500 && typeof err.body.message === 'string') return err.message;
  return purpose === 'preview'
    ? 'No hemos podido mirar las fechas. Revisa los datos y vuelve a intentarlo.'
    : 'No se han podido crear las citas. Revisa los datos y vuelve a intentarlo.';
}

/** Campo al que llevar el foco al fallar el alta. */
export function seriesErrorField(err: unknown, ends: RepeatForm['ends']): RepeatField | null {
  const code = err instanceof ApiError ? err.code : undefined;
  if (code === 'START_IN_PAST' || code === 'START_TOO_FAR' || code === 'INVALID_RANGE' || code === 'NO_DATES_AVAILABLE') return 'startsAt';
  if (code === 'INVALID_RECURRENCE' || code === 'SERIES_TOO_LONG') return ends === 'COUNT' ? 'count' : 'until';
  return null;
}

/** Choques del 409 SERIES_CONFLICTS, o null si el error es otro. */
export function seriesConflicts(err: unknown): { conflicts: SessionSeriesConflictItem[]; movable: number } | null {
  if (!(err instanceof ApiError) || err.code !== 'SERIES_CONFLICTS' || !Array.isArray(err.body.conflicts)) return null;
  return { conflicts: err.body.conflicts as SessionSeriesConflictItem[], movable: Number(err.body.movable) || 0 };
}

/** Fechas del 409 NO_DATES_AVAILABLE como vista previa, para enseñar por qué no cabe ninguna. */
export function noDatesPreview(err: unknown, timeZone: string): SessionSeriesPreview | null {
  if (!(err instanceof ApiError) || err.code !== 'NO_DATES_AVAILABLE' || !Array.isArray(err.body.skipped)) return null;
  const dates = err.body.skipped as SessionSeriesDate[];
  return { timeZone, total: dates.length, available: 0, dates };
}
