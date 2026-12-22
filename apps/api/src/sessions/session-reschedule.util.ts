import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { DEFAULT_TIME_ZONE, isValidTimeZone } from '../scheduling/time-zone.util';
import { patientDateLabel } from '../notifications/email/patient-email-layout';

/**
 * «Mover cita» (PATCH /sessions/:id/reschedule): errores con `code` estable para la web y
 * validación de la franja nueva. La lógica transaccional vive en SessionsService.reschedule.
 * Los códigos son los de packages/contracts/src/session-reschedule.ts (la API no depende del paquete).
 */

export type SessionRescheduleErrorCode =
  | 'INVALID_RANGE' | 'START_IN_PAST' | 'NO_CHANGE' | 'SESSION_OVERLAP' | 'PROCESS_NOT_ACTIVE'
  | 'NOT_OWN_SESSION' | 'SESSION_NOT_FOUND' | 'SESSION_NOT_SCHEDULED' | 'SESSION_ALREADY_STARTED' | 'SLOT_NOT_AVAILABLE';

/** Duración máxima de una cita movida (defensa ante errores de fecha; ninguna sesión dura más). */
export const MAX_SESSION_MINUTES = 12 * 60;

export function rescheduleError(status: 400 | 403 | 404 | 409, code: SessionRescheduleErrorCode, message: string) {
  if (status === 403) return new ForbiddenException({ statusCode: 403, error: 'Forbidden', code, message });
  if (status === 404) return new NotFoundException({ statusCode: 404, error: 'Not Found', code, message });
  if (status === 409) return new ConflictException({ statusCode: 409, error: 'Conflict', code, message });
  return new BadRequestException({ statusCode: 400, error: 'Bad Request', code, message });
}

/** Fechas válidas, fin posterior al inicio y duración razonable. */
export function assertSessionRange(range: { startsAt: Date; endsAt: Date }) {
  const { startsAt, endsAt } = range;
  if (Number.isNaN(startsAt.getTime()) || Number.isNaN(endsAt.getTime()) || endsAt <= startsAt) {
    throw rescheduleError(400, 'INVALID_RANGE', 'La hora de fin debe ser posterior a la de inicio');
  }
  if (endsAt.getTime() - startsAt.getTime() > MAX_SESSION_MINUTES * 60_000) {
    throw rescheduleError(400, 'INVALID_RANGE', 'Una cita no puede durar más de 12 horas');
  }
}

/** Franja nueva: fechas válidas, fin posterior al inicio, duración razonable y en el futuro. */
export function assertRescheduleTarget(
  target: { startsAt: Date; endsAt: Date },
  current: { startsAt: Date; endsAt: Date },
  now: Date,
) {
  const { startsAt, endsAt } = target;
  assertSessionRange(target);
  if (startsAt <= now) {
    throw rescheduleError(400, 'START_IN_PAST', 'No se puede mover una cita a una hora que ya ha pasado');
  }
  if (startsAt.getTime() === current.startsAt.getTime() && endsAt.getTime() === current.endsAt.getTime()) {
    throw rescheduleError(400, 'NO_CHANGE', 'La cita ya está a esa hora');
  }
}

/** «martes, 3 de noviembre, 19:30» en la zona horaria del espacio. */
export function formatAppointmentLabel(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('es-ES', {
    timeZone, weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).format(date);
}

/**
 * Aviso DENTRO del portal al paciente (y a su tutor: los avisos del portal van por patientId y los
 * leen las cuentas activas de ese paciente). Solo día y hora nuevos en la zona del espacio: sin
 * profesional, proceso, tipo de sesión ni ningún dato clínico. Nunca correo ni SMS: se guarda como
 * SENT sin NotificationDelivery. Misma transacción que el movimiento.
 */
export async function notifyPatientOfReschedule(
  tx: Prisma.TransactionClient,
  params: { workspaceId: string; patientId: string; sessionId: string; startsAt: Date; endsAt: Date; now: Date },
) {
  const workspace = await tx.workspace.findFirst({ where: { id: params.workspaceId }, select: { timeZone: true } });
  const timeZone = isValidTimeZone(workspace?.timeZone) ? workspace!.timeZone : DEFAULT_TIME_ZONE;
  await tx.notification.create({
    data: {
      workspaceId: params.workspaceId,
      audience: 'PATIENT',
      patientId: params.patientId,
      type: 'SYSTEM',
      title: 'Tu cita ha cambiado',
      body: `Tu cita ha cambiado: nueva fecha ${formatAppointmentLabel(params.startsAt, timeZone)}.`,
      actionUrl: '/portal',
      status: 'SENT',
      scheduledAt: params.now,
      sentAt: params.now,
      dedupeKey: `session-rescheduled:${params.sessionId}:${params.startsAt.toISOString()}:${params.endsAt.toISOString()}:${params.now.getTime()}`,
    },
  });
}

/** Una petición del portal sobre alguna de las citas movidas ha quedado rechazada: no lleva aviso propio. */
export const SERIES_REQUEST_REJECTED_TEXT = 'La petición que tenías pendiente sobre estas citas ya no es válida: si la necesitas, contacta con tu consulta.';

/**
 * «Esta y las siguientes» movidas: UN solo aviso en el portal, con las mismas reglas que
 * notifyPatientOfReschedule (sin profesional, proceso ni nada clínico; nunca correo ni SMS).
 */
export async function notifyPatientOfSeriesReschedule(
  tx: Prisma.TransactionClient,
  params: { workspaceId: string; patientId: string; seriesId: string; startsAt: Date[]; requestRejected: boolean; timeZone: string; now: Date },
) {
  const { workspaceId, patientId, seriesId, startsAt, requestRejected, timeZone, now } = params;
  if (!startsAt.length) return;
  const first = patientDateLabel(startsAt.reduce((a, b) => (b < a ? b : a)), timeZone);
  const [title, body] = startsAt.length === 1
    ? ['Tu cita ha cambiado', `Tu cita ha cambiado: nueva fecha ${first}.`]
    : ['Tus citas han cambiado', `Se han movido ${startsAt.length} de tus próximas citas. La primera pasa al ${first}. Consulta las demás en «Próximas citas».`];
  await tx.notification.create({
    data: {
      workspaceId, audience: 'PATIENT', patientId, type: 'SYSTEM', title,
      body: requestRejected ? `${body} ${SERIES_REQUEST_REJECTED_TEXT}` : body,
      actionUrl: '/portal', status: 'SENT', scheduledAt: now, sentAt: now,
      dedupeKey: `series-rescheduled:${seriesId}:${startsAt[0].toISOString()}:${now.getTime()}`,
    },
  });
}
