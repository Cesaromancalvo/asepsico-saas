import { Prisma } from '@prisma/client';
import { DEFAULT_TIME_ZONE, isValidTimeZone } from '../scheduling/time-zone.util';
import { patientDateLabel } from './email/patient-email-layout';

/**
 * Avisos DENTRO del portal al paciente cuando la consulta cancela citas (mismo mecanismo que «Tu cita
 * ha cambiado», ver sessions/session-reschedule.util.ts): van por workspaceId + patientId y los leen
 * las cuentas de portal activas de ese paciente (la suya o la de su tutor).
 *
 *  - Se guardan como SENT, sin NotificationDelivery: nunca correo ni SMS, ni nada en cola. Este texto
 *    (lleva fecha) no se reutiliza en correos.
 *  - Sin quién cancela ni por qué, ni profesional, proceso, terapia o tipo de sesión.
 *  - Siempre en la transacción que cancela: o se guardan la cancelación y su aviso, o ninguna.
 */
type Tx = Prisma.TransactionClient;

/** `some`: le quedan otras citas programadas (p. ej. con otro profesional); no decirle que no tiene ninguna. */
export const APPOINTMENTS_CANCELLED_TEXT = {
  one: {
    title: 'Cita cancelada',
    all: 'Se ha cancelado tu próxima cita. Contacta con tu consulta si tienes dudas.',
    some: 'Se ha cancelado una de tus próximas citas. Las demás siguen en «Próximas citas». Contacta con tu consulta si tienes dudas.',
  },
  many: {
    title: 'Citas canceladas',
    all: 'Se han cancelado tus próximas citas. Contacta con tu consulta si tienes dudas.',
    some: 'Se han cancelado algunas de tus próximas citas. Las demás siguen en «Próximas citas». Contacta con tu consulta si tienes dudas.',
  },
} as const;

function portalNotice(params: { workspaceId: string; patientId: string; title: string; body: string; now: Date; dedupeKey: string }) {
  const { now, ...rest } = params;
  return { ...rest, audience: 'PATIENT' as const, type: 'SYSTEM' as const, actionUrl: '/portal', status: 'SENT' as const, scheduledAt: now, sentAt: now };
}

/** Una cita futura cancelada por la consulta. Quien llama comprueba que era futura. */
export async function notifyPatientOfCancellation(tx: Tx, params: { workspaceId: string; patientId: string; sessionId: string; startsAt: Date; now: Date }) {
  const { workspaceId, patientId, sessionId, startsAt, now } = params;
  const workspace = await tx.workspace.findFirst({ where: { id: workspaceId }, select: { timeZone: true } });
  const timeZone = isValidTimeZone(workspace?.timeZone) ? workspace!.timeZone : DEFAULT_TIME_ZONE;
  await tx.notification.create({
    data: portalNotice({
      workspaceId, patientId, now, title: 'Cita cancelada',
      body: `Tu cita del ${patientDateLabel(startsAt, timeZone)} se ha cancelado. Si quieres otra, contacta con tu consulta.`,
      dedupeKey: `session-cancelled:${sessionId}`,
    }),
  });
}

/**
 * Una o varias citas futuras canceladas al cerrar un proceso: UN solo aviso, sin fechas y sin
 * mencionar el cierre. Llamar después de cancelarlas: mira si al paciente le queda alguna.
 */
export async function notifyPatientOfBulkCancellation(tx: Tx, params: { workspaceId: string; patientId: string; sessionIds: string[]; now: Date }) {
  const { workspaceId, patientId, sessionIds, now } = params;
  if (!sessionIds.length) return;
  const remaining = await tx.session.count({ where: { workspaceId, patientId, status: 'SCHEDULED', startsAt: { gte: now } } });
  const text = sessionIds.length === 1 ? APPOINTMENTS_CANCELLED_TEXT.one : APPOINTMENTS_CANCELLED_TEXT.many;
  await tx.notification.create({
    data: portalNotice({
      workspaceId, patientId, now, title: text.title,
      body: remaining > 0 ? text.some : text.all,
      dedupeKey: `sessions-cancelled:${sessionIds[0]}`,
    }),
  });
}
