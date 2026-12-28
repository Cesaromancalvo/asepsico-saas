/*
 * Fecha del pago en Gestión: un DÍA del calendario de la consulta («AAAA-MM-DD»), no del navegador.
 * Contrato y límites en @asepsico/contracts (payment-date.ts). Quien decide es la API; aquí se
 * avisa antes de enviar.
 */
import { PAYMENT_DATE_MAX_YEARS_BACK } from '@asepsico/contracts';
import { zonedParts } from './booking';

const iso = (year: number, month: number, day: number) =>
  `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;

/** Día del calendario en el que cae un instante, en la zona de la consulta. */
export function dayIn(instant: number | string, timeZone: string): string {
  return zonedParts(new Date(instant).toISOString(), timeZone).dateKey;
}

/** Primer día que admite la API: hoy hace un año (el 29 de febrero pasa al 28 si ese año no lo tiene). */
export function oldestPaymentDay(today: string): string {
  const [year, month, day] = today.split('-').map(Number);
  const target = year - PAYMENT_DATE_MAX_YEARS_BACK;
  return iso(target, month, Math.min(day, new Date(Date.UTC(target, month, 0)).getUTCDate()));
}

/** Qué falla en la fecha elegida, o null. Un campo de fecha a medias o imposible llega vacío. */
export function paymentDayError(day: string, today: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return 'Escribe una fecha válida.';
  if (day > today) return 'La fecha del pago no puede ser posterior a hoy.';
  if (day < oldestPaymentDay(today)) return 'La fecha del pago no puede ser de hace más de un año.';
  return null;
}

/** «23 de diciembre de 2026». */
export function formatDay(day: string): string {
  return new Date(`${day}T12:00:00Z`).toLocaleDateString('es-ES', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
}

/** Última fecha usada y el día en que se usó. */
export type RememberedDay = { day: string; chosenOn: string };

/** Fecha que se ofrece al abrir: la última usada hoy; si ha cambiado el día (o no hay), hoy. */
export function rememberedPaymentDay(last: RememberedDay | null, today: string): string {
  return last && last.chosenOn === today ? last.day : today;
}
