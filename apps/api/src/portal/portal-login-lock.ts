import type { Prisma } from '@prisma/client';
import type { PrismaService } from '../database/prisma.service';
import { LOGIN_LOCK_MINUTES, LOGIN_MAX_FAILURES } from '../auth/login-lock';

export const PORTAL_LOGIN_LOCKED_ACTION = 'PORTAL_LOGIN_LOCKED';

export type PortalAccountScope = { id: string; workspaceId: string; patientId: string };

/** Sin cuenta con acceso: la misma consulta, que no encuentra fila. */
const NO_ACCOUNT: PortalAccountScope = { id: '', workspaceId: '', patientId: '' };

/**
 * Anota el resultado de comprobar la contraseña del portal y dice si se puede entrar. Es UN solo UPDATE
 * condicionado, con el reloj de la base de datos: vale con varias instancias y con peticiones simultáneas.
 * Al 5.º fallo seguido la cuenta espera 15 minutos; los intentos durante la espera no cuentan ni la
 * alargan, y al terminar el contador empieza de cero. Siempre acotado al workspace de la cuenta. Cada
 * espera deja una auditoría en la misma transacción: o quedan las dos cosas o ninguna.
 */
export async function settlePortalLoginAttempt(
  prisma: Pick<PrismaService, '$transaction'>,
  account: PortalAccountScope | null,
  passwordOk: boolean,
): Promise<boolean> {
  const { id, workspaceId, patientId } = account ?? NO_ACCOUNT;
  return prisma.$transaction(async (tx: Prisma.TransactionClient) => {
    if (passwordOk) {
      const rows = await tx.$queryRaw<Array<{ id: string }>>`
        UPDATE "PatientPortalAccount" SET
          "failedLoginAttempts" = 0, "lockedUntil" = NULL, "lastLoginAt" = (clock_timestamp() AT TIME ZONE 'UTC')
        WHERE "id" = ${id} AND "workspaceId" = ${workspaceId} AND "patientId" = ${patientId} AND "isActive"
          AND ("lockedUntil" IS NULL OR "lockedUntil" <= (clock_timestamp() AT TIME ZONE 'UTC'))
        RETURNING "id"`;
      return account !== null && rows.length === 1;
    }
    const rows = await tx.$queryRaw<Array<{ lockedUntil: Date | null }>>`
      UPDATE "PatientPortalAccount" SET
        "failedLoginAttempts" = CASE WHEN "lockedUntil" IS NOT NULL THEN 1
          WHEN "failedLoginAttempts" + 1 >= ${LOGIN_MAX_FAILURES}::int THEN 0 ELSE "failedLoginAttempts" + 1 END,
        "lockedUntil" = CASE WHEN "lockedUntil" IS NULL AND "failedLoginAttempts" + 1 >= ${LOGIN_MAX_FAILURES}::int
          THEN (clock_timestamp() AT TIME ZONE 'UTC') + make_interval(mins => ${LOGIN_LOCK_MINUTES}::int) ELSE NULL END
      WHERE "id" = ${id} AND "workspaceId" = ${workspaceId} AND "patientId" = ${patientId} AND "isActive"
        AND ("lockedUntil" IS NULL OR "lockedUntil" <= (clock_timestamp() AT TIME ZONE 'UTC'))
      RETURNING "lockedUntil"`;
    if (account && rows[0]?.lockedUntil) {
      // Sin actor: no se sabe quién lo intentaba. Nunca el correo ni la contraseña probada.
      await tx.auditLog.create({
        data: {
          workspaceId, actorId: null, action: PORTAL_LOGIN_LOCKED_ACTION, entityType: 'PatientPortalAccount', entityId: id,
          metadata: { patientId, failedAttempts: LOGIN_MAX_FAILURES, lockMinutes: LOGIN_LOCK_MINUTES },
        },
      });
    }
    return false;
  });
}
