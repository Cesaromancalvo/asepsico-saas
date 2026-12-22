import { ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

type Tx = Prisma.TransactionClient;

export const SESSION_PRIVATE_NOTES_ARCHIVED_ACTION = 'SESSION_PRIVATE_NOTES_ARCHIVED';

/** Cita que cambia de profesional, con su resumen interno tal como está en la BD (cifrado). */
export type SessionToReassign = { id: string; internalSummary: string | null };

/**
 * Pasa citas de un profesional a otro. El resumen interno tiene autor: se archiva cifrado tal cual
 * (sin descifrar) a su nombre y el campo vivo queda vacío. Es la única vía para cambiar el
 * profesional de una cita: archivo y cambio van siempre juntos, en la transacción de quien llama.
 *
 * Todas las citas se escriben en una sola sentencia y se tratan igual, con resumen o sin él. El
 * where comprueba el resumen leído: si una cita cambió entretanto, 409 y se deshace todo.
 */
export async function reassignSessions(
  tx: Tx,
  params: { workspaceId: string; actorId: string; fromUserId: string; toUserId: string; sessions: SessionToReassign[] },
): Promise<number> {
  const { workspaceId, actorId, fromUserId, toUserId, sessions } = params;
  if (!sessions.length) return 0;

  const withSummary = sessions.filter((s) => s.internalSummary !== null && s.internalSummary !== undefined);
  const withoutSummary = sessions.filter((s) => !withSummary.includes(s));

  const privateNoteIds: string[] = [];
  for (const s of withSummary) {
    const note = await tx.sessionPrivateNote.create({
      data: { workspaceId, sessionId: s.id, authorId: fromUserId, notes: s.internalSummary!, reason: 'REASSIGNED' },
      select: { id: true },
    });
    privateNoteIds.push(note.id);
  }

  const { count } = await tx.session.updateMany({
    where: {
      workspaceId, therapistId: fromUserId, status: 'SCHEDULED',
      OR: [
        { id: { in: withoutSummary.map((s) => s.id) }, internalSummary: null },
        ...withSummary.map((s) => ({ id: s.id, internalSummary: s.internalSummary })),
      ],
    },
    data: { therapistId: toUserId, internalSummary: null },
  });
  if (count !== sessions.length) {
    throw new ConflictException({ statusCode: 409, code: 'MEMBER_CHANGED', message: 'La agenda cambió mientras se reasignaba; vuelve a intentarlo' });
  }

  if (privateNoteIds.length) {
    await tx.auditLog.create({
      data: {
        workspaceId, actorId, action: SESSION_PRIVATE_NOTES_ARCHIVED_ACTION, entityType: 'SessionPrivateNote', entityId: null,
        // Solo ids del archivo: ni el contenido ni la cita (se obtiene del propio registro).
        metadata: { authorId: fromUserId, toUserId, privateNoteIds },
      },
    });
  }
  return count;
}
