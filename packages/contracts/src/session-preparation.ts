/**
 * M2 · «Preparar la sesión» (sin IA): lo que ha pasado desde la última vez, en una pantalla.
 *
 *   GET /api/v1/sessions/:id/preparation → SessionPreparation
 *
 * Solo se abre desde la cita, a petición (no va en la agenda ni en listados). Es contenido clínico:
 *  - ASSISTANT: 403 siempre (auditado), sin confirmar si la cita existe. La web no muestra el botón.
 *  - OWNER/ADMIN sin isClinician, clínico sin proceso con el paciente o acceso excepcional: 403
 *    auditado. La web no muestra el botón si el detalle de la cita no trae `notes` (vista administrativa).
 *  - level 'TREATING' (proceso ACTIVO propio): todo lo de abajo.
 *  - level 'FORMER_AUTHOR' (su proceso con el paciente está en pausa o cerrado): SOLO LECTURA y solo
 *    lo suyo: su última nota y su proceso. therapyGoals, tasks, scales y unreadMessages vienen null.
 *    Solo puede preparar sus propias citas (si no, 403).
 * Las notas internas (internalSummary de la sesión, internalNotes del proceso) solo vienen si eres
 * su autora; si no, null.
 * Enlaces que pinta la web: tarea → ficha del paciente, pestaña de tareas (taskId); mensajes →
 * Mensajes del paciente (patientId); última nota → detalle de esa cita (sessionId).
 */

export type SessionPreparationLevel = 'TREATING' | 'FORMER_AUTHOR';

export interface SessionPreparation {
  session: {
    id: string;
    startsAt: string;
    endsAt: string;
    status: 'SCHEDULED' | 'COMPLETED' | 'CANCELLED' | 'NO_SHOW';
    patient: { id: string; firstName: string; lastName: string };
  };
  level: SessionPreparationLevel;
  /** true si no puedes escribir (proceso en pausa o cerrado). */
  readOnly: boolean;
  /** Desde cuándo se cuentan las novedades: inicio de tu última cita realizada con el paciente (o null). */
  since: string | null;
  /** Tu última nota de sesión con este paciente antes de esta cita (null si no hay). */
  lastNote: {
    sessionId: string;
    startsAt: string;
    /** Primeros 600 caracteres de la nota. */
    excerpt: string;
    truncated: boolean;
    /** Tu resumen interno de esa sesión (solo tú lo ves). */
    internalSummary: string | null;
  } | null;
  /** Proceso de la cita (o tu proceso con el paciente). null si no hay o no es legible para ti. */
  process: {
    id: string;
    title: string;
    status: 'ACTIVE' | 'PAUSED' | 'DISCHARGED' | 'CLOSED';
    goals: string | null;
    /** Solo si eres la autora del proceso. */
    internalNotes: string | null;
  } | null;
  /** Objetivos terapéuticos activos del paciente. null en FORMER_AUTHOR. */
  therapyGoals: { id: string; title: string; status: string; priority: number; targetDate: string | null }[] | null;
  /**
   * Tareas entregadas desde `since` o pendientes de revisar (SUBMITTED), máx. 10. null en FORMER_AUTHOR.
   * Sin instrucciones ni respuesta: el enlace lleva a la respuesta.
   */
  tasks: { id: string; title: string; status: string; submittedAt: string | null; reviewedAt: string | null }[] | null;
  /** Última puntuación de cada escala (y la anterior, para ver la evolución). null en FORMER_AUTHOR. */
  scales: {
    scaleCode: string;
    scaleName: string;
    administeredAt: string;
    totalScore: number | null;
    severity: string | null;
    riskFlag: boolean;
    previousTotalScore: number | null;
    previousAdministeredAt: string | null;
  }[] | null;
  /** Mensajes del paciente sin leer. null en FORMER_AUTHOR. */
  unreadMessages: number | null;
}
