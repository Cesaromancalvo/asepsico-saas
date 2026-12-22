import type { Prisma } from '@prisma/client';

/**
 * Señales de uso del espacio de prueba (E1) que se leen del registro de auditoría. Las comparten la
 * tarjeta «Tres cosas para probar» (solo las acciones del propio usuario) y el informe de activación
 * de la plataforma (solo las del titular de cada espacio). Revisión Argos 20/12:
 *  - «Tarea revisada» NUNCA se lee de TherapeuticTask: se cuenta THERAPEUTIC_TASK_UPDATED con la
 *    transición SUBMITTED → COMPLETED | CHANGES_REQUESTED filtrada en el `where`; la metadata no se
 *    selecciona ni se devuelve.
 *  - De AuditLog solo se seleccionan workspaceId, actorId, action y createdAt.
 */
export const ACTION_PORTAL_OPENED = 'SAMPLE_PORTAL_ACCESS_ISSUED';
export const ACTION_TASK_UPDATED = 'THERAPEUTIC_TASK_UPDATED';
/** «Mueve la cita del jueves»: mover o crear una cita en la agenda. */
export const AGENDA_STEP_ACTIONS = ['SESSION_RESCHEDULED', 'SESSION_CREATED', 'SESSION_SERIES_CREATED', 'SESSION_SERIES_RESCHEDULED'] as const;
/**
 * Uso de la agenda en el informe (recuento). Una serie cuenta como una acción, no como una por cita: las
 * entradas por cita (SESSION_RESCHEDULED_IN_SERIES, SESSION_CANCELLED_IN_SERIES) no van en estas listas.
 */
export const AGENDA_REPORT_ACTIONS = [
  'SESSION_CREATED', 'SESSION_RESCHEDULED', 'SESSION_STATUS_CHANGED',
  'SESSION_SERIES_CREATED', 'SESSION_SERIES_RESCHEDULED', 'SESSION_SERIES_CANCELLED',
] as const;
export const ACTION_MESSAGE_SENT = 'MESSAGE_SENT';

/** Revisión de una tarea entregada: solo la transición, sin leer la tarea. */
export const TASK_REVIEWED_WHERE: Prisma.AuditLogWhereInput = {
  action: ACTION_TASK_UPDATED,
  AND: [
    { metadata: { path: ['from'], equals: 'SUBMITTED' } },
    { OR: [{ metadata: { path: ['to'], equals: 'COMPLETED' } }, { metadata: { path: ['to'], equals: 'CHANGES_REQUESTED' } }] },
  ],
};

/** Entrada al portal del paciente: SOLO la URL fija de inicio de sesión, sin parámetros (QR). */
export function portalEntryUrl(env: NodeJS.ProcessEnv = process.env): string | null {
  const raw = env.WEB_ORIGIN ?? 'http://localhost:3000';
  let origin: URL;
  try {
    origin = new URL(raw);
  } catch {
    return null;
  }
  const local = origin.hostname === 'localhost' || origin.hostname === '127.0.0.1';
  if (origin.protocol !== 'https:' && !(local && origin.protocol === 'http:')) return null;
  if (origin.username || origin.password) return null;
  return `${origin.origin}/portal/login`;
}
