import { BadRequestException, ConflictException } from '@nestjs/common';
import { BusySlot } from '../scheduling/schedule-lock.util';
import { localToUtc, zonedParts } from '../scheduling/time-zone.util';

/**
 * Citas periódicas: cálculo puro de fechas y choques (sin base de datos). Contrato en
 * packages/contracts/src/session-series.ts (la API no depende del paquete).
 */

export const SERIES_FREQUENCIES = ['WEEKLY', 'BIWEEKLY'] as const;
export type SeriesFrequency = (typeof SERIES_FREQUENCIES)[number];
export const MAX_SERIES_SESSIONS = 26;
const STEP_DAYS: Record<SeriesFrequency, number> = { WEEKLY: 7, BIWEEKLY: 14 };
const DAY_MS = 86_400_000;

export type SeriesErrorCode =
  | 'INVALID_RECURRENCE' | 'SERIES_TOO_LONG' | 'NO_DATES_AVAILABLE' | 'NOT_IN_SERIES'
  | 'SERIES_CONFLICTS' | 'SERIES_CHANGED' | 'START_TOO_FAR';
export type SeriesConflictReason = 'SESSION_OVERLAP' | 'SLOT_NOT_AVAILABLE' | 'TIME_DOES_NOT_EXIST';
export type SeriesKeptReason = SeriesConflictReason | 'MOVED_SEPARATELY';

export function seriesError(status: 400 | 409, code: SeriesErrorCode, message: string, extra: Record<string, unknown> = {}) {
  return status === 409
    ? new ConflictException({ statusCode: 409, error: 'Conflict', code, message, ...extra })
    : new BadRequestException({ statusCode: 400, error: 'Bad Request', code, message, ...extra });
}

/** Tope de la primera cita y del destino al mover: dos años (defensa ante errores al escribir el año). */
export const MAX_SERIES_START_YEARS = 2;
export function assertSeriesHorizon(startsAt: Date, now: Date, message: string) {
  const limit = new Date(now);
  limit.setUTCFullYear(limit.getUTCFullYear() + MAX_SERIES_START_YEARS);
  if (startsAt > limit) throw seriesError(400, 'START_TOO_FAR', message);
}

/** Fecha prevista. startsAt/endsAt null: esa hora local no existe ese día (salto de marzo). */
export type SeriesDate = { date: string; startsAt: Date | null; endsAt: Date | null };

/** Día local como número de días desde 1970 (aritmética de calendario, sin horas ni cambios de hora). */
function localDay(instant: Date, timeZone: string): number {
  const p = zonedParts(instant, timeZone);
  return Date.UTC(p.year, p.month - 1, p.day) / DAY_MS;
}
const isoDay = (day: number) => new Date(day * DAY_MS).toISOString().slice(0, 10);

/** La hora local de `reference`, en otro día local. Mantiene la hora de reloj, no las 24 h exactas. */
function sameLocalTimeOn(day: number, reference: Date, durationMs: number, timeZone: string): SeriesDate {
  if (day === localDay(reference, timeZone)) {
    return { date: isoDay(day), startsAt: reference, endsAt: new Date(reference.getTime() + durationMs) };
  }
  const time = zonedParts(reference, timeZone);
  const date = new Date(day * DAY_MS);
  const minute = localToUtc(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate(), time.hour * 60 + time.minute, timeZone);
  if (!minute) return { date: isoDay(day), startsAt: null, endsAt: null };
  const startsAt = new Date(minute.getTime() + (reference.getTime() % 60_000));
  return { date: isoDay(day), startsAt, endsAt: new Date(startsAt.getTime() + durationMs) };
}

/** Todas las fechas de la serie, con la primera incluida. */
export function seriesDates(
  first: { startsAt: Date; endsAt: Date },
  recurrence: { frequency: SeriesFrequency; count?: number; until?: string },
  timeZone: string,
): SeriesDate[] {
  const hasCount = recurrence.count !== undefined && recurrence.count !== null;
  const hasUntil = recurrence.until !== undefined && recurrence.until !== null;
  if (hasCount === hasUntil) throw seriesError(400, 'INVALID_RECURRENCE', 'Indica cuántas citas quieres o hasta qué fecha, pero no las dos cosas');
  const step = STEP_DAYS[recurrence.frequency];
  const firstDay = localDay(first.startsAt, timeZone);
  const count = hasCount
    ? recurrence.count!
    : Math.floor((Date.parse(`${recurrence.until}T00:00:00Z`) / DAY_MS - firstDay) / step) + 1;
  if (!Number.isInteger(count) || count < 2) throw seriesError(400, 'INVALID_RECURRENCE', 'Con esa fecha límite la cita no se repite: elige una fecha posterior');
  if (count > MAX_SERIES_SESSIONS) {
    throw seriesError(400, 'SERIES_TOO_LONG', `Una serie puede tener como máximo ${MAX_SERIES_SESSIONS} citas: elige menos citas o una fecha límite anterior`);
  }
  const duration = first.endsAt.getTime() - first.startsAt.getTime();
  return Array.from({ length: count }, (_, i) => sameLocalTimeOn(firstDay + i * step, first.startsAt, duration, timeZone));
}

/**
 * Hora nueva de una cita posterior cuando «esta y las siguientes» pasa de `anchorSlot` a `target`: se
 * desplaza los mismos días de calendario y toma la misma hora local.
 */
export function shiftedDate(slot: Date, anchorSlot: Date, target: Date, durationMs: number, timeZone: string): SeriesDate {
  const day = localDay(slot, timeZone) + localDay(target, timeZone) - localDay(anchorSlot, timeZone);
  return sameLocalTimeOn(day, target, durationMs, timeZone);
}

/** Primer choque de la fecha con la agenda, o null. `moving`: citas que dejan libre su hueco actual. */
export function conflictOf(date: SeriesDate, busy: BusySlot[], moving: ReadonlySet<string> = new Set()): SeriesConflictReason | null {
  const { startsAt, endsAt } = date;
  if (!startsAt || !endsAt) return 'TIME_DOES_NOT_EXIST';
  const hits = busy.filter((b) => b.startsAt < endsAt && b.endsAt > startsAt && !(b.sessionId && moving.has(b.sessionId)));
  if (!hits.length) return null;
  return hits.some((b) => b.reason === 'SESSION') ? 'SESSION_OVERLAP' : 'SLOT_NOT_AVAILABLE';
}

/**
 * Choques de un movimiento en bloque. Las citas que se mueven no chocan con los huecos que dejan; pero
 * una que se queda (porque choca) sigue ocupando el suyo, así que se repite hasta que nada cambia.
 */
export function moveConflicts(targets: ReadonlyMap<string, SeriesDate>, busy: BusySlot[]): Map<string, SeriesConflictReason> {
  const moving = new Set(targets.keys());
  const conflicts = new Map<string, SeriesConflictReason>();
  for (let changed = true; changed;) {
    const found = [...moving].flatMap((id) => {
      const reason = conflictOf(targets.get(id)!, busy, moving);
      return reason ? [[id, reason] as const] : [];
    });
    for (const [id, reason] of found) { conflicts.set(id, reason); moving.delete(id); }
    changed = found.length > 0;
  }
  return conflicts;
}
