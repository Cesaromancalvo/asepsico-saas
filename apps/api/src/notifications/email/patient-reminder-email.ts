import { DEFAULT_TIME_ZONE, isValidTimeZone, localToUtc, zonedParts } from '../../scheduling/time-zone.util';
import { RenderedEmail } from './email-templates';
import { QUIET_END_HOUR, QUIET_START_HOUR, quietHoursEnd } from './email-outbox.service';
import { patientDateLabel, renderPatientEmail } from './patient-email-layout';

/**
 * M1 · Plantilla P1 «Recordatorio de cita» y cálculo de cuándo saldría.
 *
 * HOY SOLO SE USA PARA LA VISTA PREVIA y para «Enviarme una prueba» (al correo de la propia
 * profesional, con datos inventados). Ningún código envía esta plantilla a un paciente: la bandeja
 * de salida sigue cancelando las entregas PATIENT_* (TEMPLATE_UNAVAILABLE) hasta el visto bueno
 * legal y de Argos.
 *
 * Contenido (spec de recordatorios §4.1 y mitigaciones de Lex M1–M3, ya en patient-email-layout):
 * saludo, fecha y hora. Nunca apellidos, profesional, proceso, tipo de cita, lugar,
 * enlace de videollamada ni importes. El texto fijo dice «cita», nunca «sesión» ni «terapia».
 */

export const PATIENT_REMINDER_HOURS_BEFORE = 24;
/** Una cita creada o movida a menos de 24 h solo se recuerda si faltan más de 3 h. */
export const PATIENT_REMINDER_MIN_LEAD_HOURS = 3;
/** Si las 24 h antes caen en la franja silenciosa, sale a las 20:00 anteriores. */
export const PATIENT_REMINDER_EVENING_HOUR = 20;

const HOUR = 60 * 60_000;

/**
 * Saludo de la VISTA PREVIA, con un nombre inventado fijo. Esta plantilla no recibe datos de ningún
 * paciente (regla N0-10 de esta carpeta): el día que P1 se encienda, añadir el nombre de pila del
 * paciente pasará por Argos.
 */
export const PREVIEW_GREETING = 'Hola, Lucía:';

/** Recordatorio con datos inventados: solo la fecha y la hora de la cita de ejemplo. */
export function renderPatientReminderEmail(params: { startsAt: Date; timeZone: string }): RenderedEmail {
  const timeZone = isValidTimeZone(params.timeZone) ? params.timeZone : DEFAULT_TIME_ZONE;
  const zoneNote = timeZone === 'Europe/Madrid' ? ' (hora peninsular)' : '';
  return renderPatientEmail({
    template: 'PATIENT_APPOINTMENT_REMINDER',
    startsAt: params.startsAt,
    timeZone,
    greeting: PREVIEW_GREETING,
    lines: [
      `Te recordamos tu cita: ${patientDateLabel(params.startsAt, timeZone)}${zoneNote}.`,
      'Si no puedes venir, avisa a tu consulta con tiempo.',
    ],
    portalUrl: null,
  });
}

/** Cita de ejemplo de la vista previa: mañana a las 10:00 (hora local del espacio). */
export function previewAppointmentStart(now: Date, timeZone: string): Date {
  const tz = isValidTimeZone(timeZone) ? timeZone : DEFAULT_TIME_ZONE;
  const today = zonedParts(now, tz);
  const tomorrow = new Date(Date.UTC(today.year, today.month - 1, today.day + 1));
  return localToUtc(tomorrow.getUTCFullYear(), tomorrow.getUTCMonth() + 1, tomorrow.getUTCDate(), 10 * 60, tz) ?? new Date(now.getTime() + 24 * HOUR);
}

export function renderPatientReminderPreview(now: Date, timeZone: string): RenderedEmail {
  return renderPatientReminderEmail({ startsAt: previewAppointmentStart(now, timeZone), timeZone });
}

/** 20:00 local del día anterior a la franja silenciosa en la que cae `date`; null si no cae. */
function eveningBeforeQuietHours(date: Date, timeZone: string): Date | null {
  const p = zonedParts(date, timeZone);
  if (p.hour >= QUIET_END_HOUR && p.hour < QUIET_START_HOUR) return null;
  const day = new Date(Date.UTC(p.year, p.month - 1, p.day - (p.hour < QUIET_END_HOUR ? 1 : 0)));
  return localToUtc(day.getUTCFullYear(), day.getUTCMonth() + 1, day.getUTCDate(), PATIENT_REMINDER_EVENING_HOUR * 60, timeZone)
    ?? new Date(date.getTime() - HOUR);
}

export type ReminderTiming = { kind: 'AT'; at: Date } | { kind: 'TOO_LATE' };

/**
 * Cuándo saldría el recordatorio de una cita (spec de recordatorios §4.3):
 *  - 24 h antes; si cae entre las 21:00 y las 07:00 locales, a las 20:00 anteriores;
 *  - si esa hora ya pasó: en la siguiente pasada si faltan más de 3 h y no es de noche; si no, no sale.
 */
export function reminderTiming(startsAt: Date, now: Date, timeZone: string): ReminderTiming {
  const tz = isValidTimeZone(timeZone) ? timeZone : DEFAULT_TIME_ZONE;
  const target = new Date(startsAt.getTime() - PATIENT_REMINDER_HOURS_BEFORE * HOUR);
  const planned = eveningBeforeQuietHours(target, tz) ?? target;
  if (planned.getTime() > now.getTime()) return { kind: 'AT', at: planned };
  if (startsAt.getTime() - now.getTime() <= PATIENT_REMINDER_MIN_LEAD_HOURS * HOUR) return { kind: 'TOO_LATE' };
  if (quietHoursEnd(now, tz)) return { kind: 'TOO_LATE' };
  return { kind: 'AT', at: now };
}
