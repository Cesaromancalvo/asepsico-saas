/*
 * Fila de la bandeja de Mensajes. Es un listado: quién escribió el último mensaje, cuándo y cuántos
 * hay sin leer, nunca su texto (contenido clínico; solo se lee dentro de la conversación).
 *
 * Vale con la API que manda el último mensaje con su texto, sin él o sin nada: si no se sabe cuál es
 * el último, se enseña la última actividad y no se afirma que no haya mensajes.
 */
import { formatShortDateTime } from './date-format';

export type ConversationRow = {
  canReadMessages?: boolean;
  unreadCount?: number | null;
  updatedAt: string;
  lastActivityAt?: string;
  messages?: Array<{ senderType?: string; createdAt?: string }>;
};

const SENDER: Record<string, string> = { PATIENT: 'Último mensaje del paciente', PROFESSIONAL: 'Último mensaje del profesional' };

export function describeConversation(row: ConversationRow): { who: string | null; when: string; unread: string | null } {
  const activity = `Última actividad: ${formatShortDateTime(row.lastActivityAt ?? row.updatedAt)}`;
  if (row.canReadMessages === false) return { who: 'Contenido reservado a su terapeuta', when: activity, unread: null };
  const last = row.messages?.[0];
  const who = SENDER[last?.senderType ?? ''] ?? null;
  return {
    who,
    when: who && last?.createdAt ? formatShortDateTime(last.createdAt) : activity,
    unread: row.unreadCount ? `${row.unreadCount} sin leer` : null,
  };
}
