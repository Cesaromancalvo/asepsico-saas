/**
 * M1 · Recordatorios de cita por email a pacientes, VISIBLES en el espacio de prueba.
 *
 * En el espacio de prueba (entorno demo) la profesional ve el interruptor, el email tal como lo
 * recibiría el paciente (con datos inventados), la regla «solo a pacientes que han dicho que sí»,
 * puede mandarse una prueba A SU PROPIO CORREO y ve en cada cita «Se enviaría el día X a las Y».
 * NUNCA se envía nada a pacientes, ni inventados ni reales. Fuera del entorno de prueba la función
 * sigue apagada (availability = 'PENDING_APPROVAL') hasta el visto bueno legal y de Argos.
 *
 *   GET   /api/v1/notifications/patient-reminders             → PatientRemindersSettings      (OWNER/ADMIN)
 *   PATCH /api/v1/notifications/patient-reminders             ← UpdatePatientRemindersRequest (OWNER/ADMIN, CSRF)
 *                                                             → PatientRemindersSettings
 *   POST  /api/v1/notifications/patient-reminders/test-email  → PatientReminderTestEmailResult (OWNER/ADMIN, CSRF)
 *   GET   /api/v1/sessions/:id/reminder-preview               → SessionReminderPreview
 *         (OWNER/ADMIN/ASSISTANT: cualquier cita del espacio; THERAPIST: solo las suyas)
 *
 * Errores:
 *   403 → rol no permitido (queda auditado).
 *   409 { code: 'PATIENT_REMINDERS_PENDING_APPROVAL' } → encender fuera del espacio de prueba.
 *   409 { code: 'TEST_EMAIL_UNAVAILABLE' } → el correo saliente no está configurado o tu cuenta no
 *        tiene un correo al que se pueda enviar (no consume intentos).
 *   429 { code: 'TEST_EMAIL_DAILY_LIMIT' } → ya te has mandado las pruebas de hoy (24 h).
 */

/** PREVIEW_ONLY: espacio de prueba (se ve, no sale nada). PENDING_APPROVAL: apagado hasta el OK. */
export type PatientRemindersAvailability = 'PREVIEW_ONLY' | 'PENDING_APPROVAL';

export interface PatientReminderEmailPreview {
  /** Nombre visible del remitente tal como lo vería el paciente (neutro). */
  senderName: string;
  subject: string;
  /** Lo que se ve en la notificación del móvil: el saludo y la primera línea («Hola, Lucía: Te recordamos…»). */
  previewLine: string;
  /** Cuerpo completo en texto plano (con datos inventados). La web lo pinta como texto, no como HTML. */
  text: string;
}

export interface PatientRemindersSettings {
  availability: PatientRemindersAvailability;
  /** Interruptor del espacio. Siempre false fuera del espacio de prueba. */
  enabled: boolean;
  /** Nombre del remitente guardado (null = el de por defecto, «Avisos de cita»). */
  senderName: string | null;
  /** Nombre que se usará de verdad (si el guardado no es neutro, el de por defecto). */
  effectiveSenderName: string;
  /** Siempre 24. */
  hoursBefore: number;
  /** Regla fija: solo a pacientes que han dicho que sí. */
  rule: 'OPT_IN_ONLY';
  preview: PatientReminderEmailPreview;
  testEmail: {
    /** true si ahora se puede mandar la prueba (correo configurado y cuenta con correo válido). */
    available: boolean;
    dailyLimit: number;
    remainingToday: number;
    /** Correo de TU cuenta, enmascarado (p. ej. «l***@dominio.es»), o null si no hay. */
    recipientMasked: string | null;
  };
}

export interface UpdatePatientRemindersRequest {
  enabled?: boolean;
  /** 1–60 caracteres; null o '' vuelve al de por defecto. */
  senderName?: string | null;
}

export interface PatientReminderTestEmailResult {
  status: 'SENT' | 'FAILED';
  remainingToday: number;
  recipientMasked: string;
}

/**
 * Estado del recordatorio de UNA cita. Sin contenido clínico ni dirección de email.
 *  - WOULD_SEND: se enviaría en `wouldSendAt` (en el espacio de prueba no sale nada: `sends` = false).
 *  - WORKSPACE_OFF: el interruptor del espacio está apagado.
 *  - NO_PATIENT_CONSENT: el paciente no ha dicho que sí.
 *  - NO_EMAIL: el paciente no tiene email en la ficha.
 *  - TOO_LATE: la cita está demasiado cerca (≤ 3 h, o el momento de enviarlo cae de noche).
 *  - NOT_SCHEDULED: la cita no está programada o ya pasó.
 *  - PENDING_APPROVAL: fuera del espacio de prueba la función sigue apagada.
 */
export type SessionReminderPreviewStatus =
  | 'WOULD_SEND'
  | 'WORKSPACE_OFF'
  | 'NO_PATIENT_CONSENT'
  | 'NO_EMAIL'
  | 'TOO_LATE'
  | 'NOT_SCHEDULED'
  | 'PENDING_APPROVAL';

export interface SessionReminderPreview {
  sessionId: string;
  availability: PatientRemindersAvailability;
  status: SessionReminderPreviewStatus;
  /** ISO 8601. Solo con WOULD_SEND. La web lo pinta en la zona del espacio. */
  wouldSendAt: string | null;
  /** Siempre false: hoy no se envía nada a pacientes. */
  sends: false;
}
