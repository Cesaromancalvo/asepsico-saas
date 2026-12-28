import { BadRequestException } from '@nestjs/common';
import { DEFAULT_TIME_ZONE, isValidTimeZone, localToUtc, zonedParts } from '../scheduling/time-zone.util';

/**
 * Fecha de un pago: un DÍA del calendario del espacio («AAAA-MM-DD»), sin hora. Copia de los códigos y
 * del límite para la web en packages/contracts (payment-date.ts); un test exige que coincidan.
 */
export const PAYMENT_DATE_MAX_YEARS_BACK = 1;
export const PAYMENT_DATE_INVALID = 'PAYMENT_DATE_INVALID';
export const PAYMENT_DATE_IN_FUTURE = 'PAYMENT_DATE_IN_FUTURE';
export const PAYMENT_DATE_TOO_OLD = 'PAYMENT_DATE_TOO_OLD';

const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const NOON = 12 * 60;

const dateError = (code: string, message: string) => new BadRequestException({ statusCode: 400, code, message });
const iso = (year: number, month: number, day: number) =>
  `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;

/** Día del calendario en el que cae `date` en la zona del espacio. */
export function dayIn(date: Date, timeZone: string): string {
  const p = zonedParts(date, isValidTimeZone(timeZone) ? timeZone : DEFAULT_TIME_ZONE);
  return iso(p.year, p.month, p.day);
}

/** El mismo día, `years` años antes; el 29 de febrero pasa al 28 si ese año no lo tiene. */
function yearsBefore(day: string, years: number): string {
  const [year, month, date] = day.split('-').map(Number);
  const lastOfMonth = new Date(Date.UTC(year - years, month, 0)).getUTCDate();
  return iso(year - years, month, Math.min(date, lastOfMonth));
}

/**
 * Instante que se guarda en Payment.paidAt para un día elegido: hoy → ahora; otro día → las 12:00
 * locales, para que se lea el mismo día aunque el navegador esté en otra zona cercana (p. ej. Canarias).
 * 400 si el día no existe, es posterior a hoy o de hace más de PAYMENT_DATE_MAX_YEARS_BACK años.
 */
export function resolvePaidAt(day: string, now: Date, timeZone: string): Date {
  const tz = isValidTimeZone(timeZone) ? timeZone : DEFAULT_TIME_ZONE;
  const [, year, month, date] = (DAY_RE.exec(day) ?? []).map(Number);
  const calendar = new Date(Date.UTC(year, month - 1, date));
  if (Number.isNaN(calendar.getTime()) || calendar.toISOString().slice(0, 10) !== day) {
    throw dateError(PAYMENT_DATE_INVALID, 'La fecha del pago no es válida');
  }
  const today = dayIn(now, tz);
  if (day > today) throw dateError(PAYMENT_DATE_IN_FUTURE, 'La fecha del pago no puede ser posterior a hoy');
  if (day < yearsBefore(today, PAYMENT_DATE_MAX_YEARS_BACK)) {
    throw dateError(PAYMENT_DATE_TOO_OLD, 'La fecha del pago no puede ser de hace más de un año');
  }
  if (day === today) return now;
  const paidAt = localToUtc(year, month, date, NOON, tz);
  if (!paidAt) throw dateError(PAYMENT_DATE_INVALID, 'La fecha del pago no es válida');
  return paidAt;
}
