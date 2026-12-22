/**
 * Citas periódicas (semanal o quincenal, máximo 26).
 *
 *   POST  /sessions/series/preview          → 200 SessionSeriesPreview. No escribe nada.
 *   POST  /sessions/series                  → 201 SessionSeriesCreated. No crea las fechas que chocan.
 *   GET   /sessions/:id/series              → 200 SessionSeriesScope: a cuántas citas afectaría «esta y las siguientes».
 *   PATCH /sessions/:id/series/reschedule   → 200 SessionSeriesRescheduled. «Esta y las siguientes».
 *   PATCH /sessions/:id/series/cancel       → 200 SessionSeriesCancelled. «Esta y las siguientes». Sin cuerpo.
 *
 * «Solo esta»: los endpoints de siempre, PATCH /sessions/:id/reschedule y PATCH /sessions/:id/close.
 * Una cita es de una serie si `seriesId` no es null (viene en GET /sessions, en el detalle y en la agenda del paciente).
 *
 * Roles: OWNER, ADMIN y ASSISTANT sobre cualquier cita del espacio; THERAPIST solo sobre las suyas.
 * Las respuestas solo llevan ids de cita y horas: nada clínico ni de otros pacientes, para ningún rol.
 *
 * Fechas: `startsAt`/`endsAt` son instantes ISO 8601 con zona. Las repeticiones mantienen la HORA LOCAL
 * del espacio (Workspace.timeZone) al cruzar los cambios de hora de marzo y octubre.
 */
export type SessionSeriesFrequency = 'WEEKLY' | 'BIWEEKLY';
export const SESSION_SERIES_MAX = 26;

/** Exactamente uno de los dos: `count` (2–26, contando la primera y las que choquen) o `until` (YYYY-MM-DD local, incluido). */
export interface SessionSeriesRecurrence {
  frequency: SessionSeriesFrequency;
  count?: number;
  until?: string;
}

/** Mismos campos que POST /sessions salvo `notes`, que no se admite (400). */
export interface CreateSessionSeriesRequest {
  patientId: string;
  clinicalProcessId?: string;
  /** Si falta, el responsable del proceso (igual que en POST /sessions). */
  therapistId?: string;
  /** Primera cita: en el futuro. */
  startsAt: string;
  endsAt: string;
  type?: 'INDIVIDUAL' | 'COUPLE' | 'FAMILY' | 'GROUP' | 'FOLLOW_UP' | 'ASSESSMENT';
  location?: string;
  videoCallUrl?: string;
  recurrence: SessionSeriesRecurrence;
}

export type SessionSeriesConflictReason =
  /** El profesional ya tiene otra cita en ese horario. */
  | 'SESSION_OVERLAP'
  /** Hay una solicitud de cita del portal pendiente en ese horario. */
  | 'SLOT_NOT_AVAILABLE'
  /** Esa hora no existe ese día (salto de hora de marzo). `startsAt` y `endsAt` son null. */
  | 'TIME_DOES_NOT_EXIST';

export interface SessionSeriesDate {
  /** Día local del espacio, YYYY-MM-DD. */
  date: string;
  startsAt: string | null;
  endsAt: string | null;
  /** null = libre. */
  conflict: SessionSeriesConflictReason | null;
}

export interface SessionSeriesPreview {
  timeZone: string;
  total: number;
  available: number;
  dates: SessionSeriesDate[];
}

export interface SessionSeriesSlot { id: string; startsAt: string; endsAt: string; }

export interface SessionSeriesCreated {
  seriesId: string;
  timeZone: string;
  requested: number;
  created: SessionSeriesSlot[];
  /** Fechas no creadas, con su motivo («3 fechas no creadas: …»). */
  skipped: SessionSeriesDate[];
}

export type SessionSeriesKeptReason =
  | SessionSeriesConflictReason
  /** Solo al mover: esa cita se movió antes por separado y conserva su hora. */
  | 'MOVED_SEPARATELY'
  /** No se cambia en bloque; hay que hacerlo desde la propia cita. */
  | 'NOT_CHANGEABLE';

/** Cita posterior que NO se ha tocado: conserva la hora indicada. */
export interface SessionSeriesKept extends SessionSeriesSlot { reason: SessionSeriesKeptReason; }

/** Para confirmar antes de actuar. `changeable: false`: la propia cita ya no se puede cambiar en bloque. */
export interface SessionSeriesScope {
  seriesId: string;
  changeable: boolean;
  /** `count` incluye esta cita. */
  cancel: { count: number; lastStartsAt: string | null; kept: SessionSeriesKept[] };
  /** Sin contar los choques, que dependen de la hora nueva. */
  move: { count: number; lastStartsAt: string | null; kept: SessionSeriesKept[] };
}

export interface RescheduleSessionSeriesRequest {
  /** Hora nueva de ESTA cita; las siguientes se desplazan los mismos días y pasan a la misma hora local. */
  startsAt: string;
  endsAt: string;
  /** false (por defecto): si alguna fecha choca, 409 SERIES_CONFLICTS y no se mueve ninguna. true: se mueven las demás. */
  skipConflicts?: boolean;
}

export interface SessionSeriesRescheduled { seriesId: string; moved: SessionSeriesSlot[]; notMoved: SessionSeriesKept[]; }
export interface SessionSeriesCancelled { seriesId: string; cancelled: SessionSeriesSlot[]; notCancelled: SessionSeriesKept[]; }

export type SessionSeriesErrorCode =
  /** 400: ni `count` ni `until`, los dos a la vez, o una fecha límite que no deja ninguna repetición. */
  | 'INVALID_RECURRENCE'
  /** 400: más de 26 citas. */
  | 'SERIES_TOO_LONG'
  /** 409 (crear): chocan todas las fechas; no se ha creado nada. Lleva `skipped`. */
  | 'NO_DATES_AVAILABLE'
  /** 400: la cita no pertenece a ninguna serie. */
  | 'NOT_IN_SERIES'
  /** 409: esta cita no se puede cambiar en bloque; usar «solo esta». */
  | 'SERIES_NOT_CHANGEABLE'
  /** 409 (mover): alguna de las siguientes choca y no se envió `skipConflicts`. Lleva `conflicts` y `movable`. */
  | 'SERIES_CONFLICTS'
  /** 409: algo cambió mientras se guardaba; no se ha aplicado nada. */
  | 'SERIES_CHANGED'
  /** Además, los de «Mover cita», con el mismo código HTTP y significado. */
  | import('./session-reschedule').SessionRescheduleErrorCode;

export interface SessionSeriesConflictItem {
  sessionId: string;
  /** Hora actual, que conservaría. */
  current: { startsAt: string; endsAt: string };
  /** Hora a la que debería pasar. */
  target: SessionSeriesDate;
}

export interface SessionSeriesError {
  statusCode: 400 | 403 | 404 | 409;
  error: string;
  code: SessionSeriesErrorCode;
  message: string;
  skipped?: SessionSeriesDate[];
  conflicts?: SessionSeriesConflictItem[];
  movable?: number;
}
