/*
 * M1 · Recordatorios de cita por email a pacientes, visibles en el espacio de prueba.
 *
 * API (contrato en @asepsico/contracts, patient-reminders.ts):
 *   GET/PATCH /notifications/patient-reminders             (OWNER/ADMIN)
 *   POST      /notifications/patient-reminders/test-email  (OWNER/ADMIN; solo a tu propio correo)
 *   GET       /sessions/:id/reminder-preview
 *
 * NO SE ENVÍA NADA A PACIENTES: los textos lo dicen siempre y nunca prometen un envío. Fuera del
 * espacio de prueba (PENDING_APPROVAL) no se ofrece encenderlo.
 */
import type {
  PatientReminderTestEmailResult, PatientRemindersSettings, SessionReminderPreview, UpdatePatientRemindersRequest,
} from '@asepsico/contracts';
import { api, ApiError, apiErrorCode } from './api';
import { isAdminRole, type Viewer } from './clinical';
import { DEFAULT_TIME_ZONE, rescheduleNoticeDate } from './reschedule';

export type { PatientReminderTestEmailResult, PatientRemindersSettings, SessionReminderPreview };

export const PATIENT_REMINDERS_PATH = '/settings/patient-reminders';
export const SENDER_NAME_MAX = 60;
const BASE = '/notifications/patient-reminders';

export const NOTHING_SENT_TITLE = 'A tus pacientes no les llega nada';
export const NOTHING_SENT_TEXT =
  'Estás en el espacio de prueba: aquí ves cómo sería el recordatorio y puedes mandarte uno a tu propio correo. No se envía ningún email a pacientes, ni con el recordatorio encendido.';
export const PENDING_TITLE = 'Los recordatorios todavía no se pueden usar';
export const PENDING_TEXT = 'Aún los estamos revisando. No tienes que hacer nada: no se envía ningún recordatorio a tus pacientes.';

export const fetchPatientReminders = () => api<PatientRemindersSettings>(BASE);

export const updatePatientReminders = (body: UpdatePatientRemindersRequest) =>
  api<PatientRemindersSettings>(BASE, { method: 'PATCH', body: JSON.stringify(body) });

/** Sin cuerpo a propósito: el destinatario es siempre el correo de tu cuenta y lo decide la API. */
export const sendReminderTestEmail = () => api<PatientReminderTestEmailResult>(`${BASE}/test-email`, { method: 'POST' });

export const fetchReminderPreview = (sessionId: string) => api<SessionReminderPreview>(`/sessions/${sessionId}/reminder-preview`);

export function isPendingApproval(err: unknown): boolean {
  return apiErrorCode(err) === 'PATIENT_REMINDERS_PENDING_APPROVAL';
}

export function isDailyLimit(err: unknown): boolean {
  return apiErrorCode(err) === 'TEST_EMAIL_DAILY_LIMIT';
}

export function settingsErrorMessage(err: unknown, action: 'load' | 'save'): string {
  if (err instanceof ApiError && err.status === 403) return 'Solo la titular o administración pueden ver y cambiar los recordatorios.';
  if (err instanceof ApiError && err.code === 'SESSION_EXPIRED') return err.message;
  return action === 'load'
    ? 'No hemos podido cargar los recordatorios. Comprueba la conexión y vuelve a intentarlo.'
    : 'No se ha podido guardar. Comprueba la conexión y vuelve a intentarlo.';
}

export function testEmailErrorMessage(err: unknown): string {
  if (isDailyLimit(err)) return 'Ya te has mandado las pruebas de hoy. Podrás mandarte otra mañana.';
  if (apiErrorCode(err) === 'TEST_EMAIL_UNAVAILABLE') return 'Ahora mismo no podemos mandar la prueba a tu correo. Inténtalo más tarde.';
  if (err instanceof ApiError && (err.status === 429 || err.code === 'SESSION_EXPIRED')) return err.message;
  if (err instanceof ApiError && err.status === 403) return 'Solo la titular o administración pueden mandarse la prueba.';
  return 'No se ha podido mandar la prueba. Comprueba la conexión y vuelve a intentarlo.';
}

export function testEmailResultText(result: PatientReminderTestEmailResult): string {
  return result.status === 'SENT'
    ? `Prueba enviada a tu correo (${result.recipientMasked}). Si no la ves, mira en correo no deseado.`
    : 'La prueba no ha salido. Vuelve a intentarlo en unos minutos.';
}

export function remainingText(test: PatientRemindersSettings['testEmail']): string {
  if (test.remainingToday <= 0) return `Ya te has mandado las ${test.dailyLimit} pruebas de hoy. Podrás mandarte otra mañana.`;
  return test.remainingToday === 1 ? 'Te queda 1 prueba hoy.' : `Te quedan ${test.remainingToday} pruebas hoy.`;
}

/** ¿Se pregunta por el recordatorio de esta cita? Mismo criterio que la API, para no generar un 403 auditado. */
export function canSeeReminder(
  session: { status?: string | null; startsAt: string; therapistId?: string | null },
  viewer: Viewer | null,
  now: Date = new Date(),
): boolean {
  if (!viewer?.role || session.status !== 'SCHEDULED' || new Date(session.startsAt).getTime() <= now.getTime()) return false;
  return isAdminRole(viewer.role) || viewer.role === 'ASSISTANT' || (Boolean(viewer.userId) && session.therapistId === viewer.userId);
}

/** Frase para la cita. null = no se enseña nada (fuera del espacio de prueba, o la cita ya pasó). */
export function reminderPreviewText(preview: SessionReminderPreview, timeZone: string = DEFAULT_TIME_ZONE): string | null {
  if (preview.availability !== 'PREVIEW_ONLY') return null;
  switch (preview.status) {
    case 'WOULD_SEND': return preview.wouldSendAt ? `Se enviaría el ${rescheduleNoticeDate(preview.wouldSendAt, timeZone)}.` : null;
    case 'WORKSPACE_OFF': return 'Los recordatorios están apagados en este espacio.';
    case 'NO_PATIENT_CONSENT': return 'No se enviaría: el paciente no ha dicho que sí a recibirlos.';
    case 'NO_EMAIL': return 'No se enviaría: no hay un email al que mandarlo.';
    case 'TOO_LATE': return 'No se enviaría: la cita está demasiado cerca.';
    default: return null;
  }
}
