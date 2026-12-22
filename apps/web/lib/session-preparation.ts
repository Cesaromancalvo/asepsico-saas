/*
 * M2 · «Preparar la sesión»: lo que ha pasado desde la última cita, en una pantalla.
 *
 * API: GET /sessions/:id/preparation (contrato en @asepsico/contracts, session-preparation.ts).
 * Es CONTENIDO CLÍNICO: se pide solo cuando la profesional lo abre desde la cita, vive en el estado
 * del panel y desaparece al cerrarlo. Nada se guarda en el navegador (ni localStorage, ni caché
 * HTTP: `no-store`) ni se escribe en la consola.
 */
import type { SessionPreparation } from '@asepsico/contracts';
import { api, ApiError } from './api';
import type { Viewer } from './clinical';
import { isOwnSession } from './session-outcome';

export type { SessionPreparation };

export function fetchSessionPreparation(sessionId: string): Promise<SessionPreparation> {
  return api<SessionPreparation>(`/sessions/${sessionId}/preparation`, { cache: 'no-store' });
}

/**
 * ¿Se ofrece «Preparar» en Mi jornada? Cita programada, propia y con proceso: es lo que se sabe sin
 * preguntar por el contenido clínico. En las demás el botón es «Ver cita».
 */
export function canPrepareFromDay(
  session: { status?: string | null; therapistId?: string | null; clinicalProcess?: unknown },
  viewer: Viewer | null,
): boolean {
  return session.status === 'SCHEDULED' && viewer?.isClinician === true && isOwnSession(session, viewer) && Boolean(session.clinicalProcess);
}

/**
 * ¿Se ofrece en el detalle de la cita? Solo si la API ha devuelto las notas de esta cita
 * (`access.canRead`). Quien tiene la vista administrativa no ve el botón ni se hace la llamada.
 */
export function canOfferPreparation(session: { status?: string | null }, access: { canRead: boolean } | null): boolean {
  return session.status === 'SCHEDULED' && access?.canRead === true;
}

export type PreparationProblem = { title: string; text: string; retry: boolean };

/** Texto para cada fallo, sin repetir el mensaje técnico de la API. */
export function preparationProblem(err: unknown): PreparationProblem {
  const status = err instanceof ApiError ? err.status : 0;
  if (status === 403) {
    return { title: 'No puedes preparar esta sesión', text: 'Solo puede hacerlo el profesional que atiende a este paciente.', retry: false };
  }
  if (status === 404) {
    return { title: 'No encontramos esta cita', text: 'Puede que se haya borrado. Vuelve a la agenda para comprobarlo.', retry: false };
  }
  if (status === 401) {
    return { title: 'Tu sesión ha caducado', text: 'Inicia sesión de nuevo y vuelve a abrir la cita.', retry: false };
  }
  return { title: 'No hemos podido preparar la sesión', text: 'Comprueba la conexión y vuelve a intentarlo.', retry: true };
}

/** true si no hay nada que enseñar (primera cita con el paciente, proceso sin rellenar…). */
export function isEmptyPreparation(data: SessionPreparation): boolean {
  return !data.lastNote
    && !data.process?.goals
    && !data.process?.internalNotes
    && !data.therapyGoals?.length
    && !data.tasks?.length
    && !data.scales?.length
    && !data.unreadMessages;
}

export const PREPARATION_PROCESS_LABEL: Record<NonNullable<SessionPreparation['process']>['status'], string> = {
  ACTIVE: 'Activo', PAUSED: 'En pausa', DISCHARGED: 'De alta', CLOSED: 'Cerrado',
};

export function taskStatusLabel(task: { status: string }): string {
  if (task.status === 'SUBMITTED') return 'Por revisar';
  if (task.status === 'CHANGES_REQUESTED') return 'Cambios pedidos';
  return task.status === 'COMPLETED' ? 'Revisada' : 'Entregada';
}

export function unreadLabel(count: number): string {
  return count === 1 ? '1 mensaje sin leer' : `${count} mensajes sin leer`;
}

export function formatDay(iso: string): string {
  return new Intl.DateTimeFormat('es-ES', { day: 'numeric', month: 'long', year: 'numeric' }).format(new Date(iso));
}
