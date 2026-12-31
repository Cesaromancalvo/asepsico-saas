import type { Prisma } from '@prisma/client';
import type { PrismaService } from '../database/prisma.service';

/**
 * Bloqueo temporal por cuenta en el login del personal.
 *
 * - El estado vive en la fila de User y cada resultado se anota con UN UPDATE condicionado: vale con
 *   varias instancias de la API y con peticiones simultáneas. El reloj es el de la base de datos.
 * - Al 5.º fallo seguido, la cuenta espera 15 minutos. Los intentos hechos durante la espera no cuentan
 *   ni la alargan; al terminar, el contador empieza de cero.
 * - La respuesta es siempre el mismo 401 (contraseña incorrecta, cuenta inexistente o en espera) y el
 *   trabajo hecho, equivalente.
 * - Quien entra desde una IP con la que esa cuenta ya abrió sesión en los últimos 30 días no espera: así
 *   los fallos de terceros no dejan fuera a la titular en su lugar habitual. Le sigue aplicando el límite por IP.
 * - Las sesiones abiertas no se ven afectadas (la renovación no pasa por aquí).
 */
export const LOGIN_MAX_FAILURES = 5;
export const LOGIN_LOCK_MINUTES = 15;
export const LOGIN_KNOWN_IP_DAYS = 30;
export const LOGIN_LOCKED_ACTION = 'USER_LOGIN_LOCKED';

/** Olvida los fallos de login (acceso correcto o cambio de contraseña). */
export const RESET_LOGIN_FAILURES = { loginFailedAttempts: 0, loginLockedUntil: null } as const;

/** Hash (coste STAFF_BCRYPT_COST) de una clave aleatoria que no se guardó. No es de ninguna cuenta. */
export const UNKNOWN_ACCOUNT_HASH = '$2b$12$d.WpA8UzXFptqsN7WiNEkeaQHAN43rSwhAilRXHdfOmt5eojky3xW';

export type LoginMeta = { ip?: string; userAgent?: string };

/** ¿Ha abierto sesión esta cuenta desde esta IP hace poco? */
export async function isKnownLoginIp(prisma: Pick<PrismaService, 'refreshToken'>, userId: string, ip: string | undefined): Promise<boolean> {
  if (!ip) return false;
  const since = new Date(Date.now() - LOGIN_KNOWN_IP_DAYS * 24 * 60 * 60_000);
  return (await prisma.refreshToken.findFirst({ where: { userId, ipAddress: ip, createdAt: { gte: since } }, select: { id: true } })) !== null;
}

/**
 * Anota el resultado de comprobar la contraseña y decide si se puede seguir. `account` null = no hay
 * cuenta con acceso: se ejecuta la misma consulta, que no encuentra fila.
 */
export async function settleLoginAttempt(
  prisma: Pick<PrismaService, '$transaction'>,
  account: { userId: string; workspaceId: string } | null,
  passwordOk: boolean,
  knownIp: boolean,
  meta: LoginMeta,
): Promise<boolean> {
  const userId = account?.userId ?? '';
  return prisma.$transaction(async (tx: Prisma.TransactionClient) => {
    if (passwordOk) {
      const rows = await tx.$queryRaw<Array<{ id: string }>>`
        UPDATE "User" SET "loginFailedAttempts" = 0, "loginLockedUntil" = NULL
        WHERE "id" = ${userId}
          AND ("loginLockedUntil" IS NULL OR "loginLockedUntil" <= (clock_timestamp() AT TIME ZONE 'UTC'))
        RETURNING "id"`;
      return account !== null && (rows.length === 1 || knownIp);
    }

    const rows = await tx.$queryRaw<Array<{ loginLockedUntil: Date | null }>>`
      UPDATE "User" SET
        "loginFailedAttempts" = CASE WHEN "loginFailedAttempts" + 1 >= ${LOGIN_MAX_FAILURES}::int THEN 0 ELSE "loginFailedAttempts" + 1 END,
        "loginLockedUntil" = CASE WHEN "loginFailedAttempts" + 1 >= ${LOGIN_MAX_FAILURES}::int
          THEN (clock_timestamp() AT TIME ZONE 'UTC') + make_interval(mins => ${LOGIN_LOCK_MINUTES}::int) ELSE NULL END
      WHERE "id" = ${userId}
        AND ("loginLockedUntil" IS NULL OR "loginLockedUntil" <= (clock_timestamp() AT TIME ZONE 'UTC'))
      RETURNING "loginLockedUntil"`;
    if (account && rows[0]?.loginLockedUntil) {
      // Sin actor: no se sabe quién lo intentaba. Nunca el correo ni la contraseña probada.
      await tx.auditLog.create({
        data: {
          workspaceId: account.workspaceId,
          action: LOGIN_LOCKED_ACTION,
          entityType: 'User',
          entityId: account.userId,
          metadata: { failedAttempts: LOGIN_MAX_FAILURES, lockMinutes: LOGIN_LOCK_MINUTES },
          ipAddress: meta.ip,
          userAgent: meta.userAgent,
        },
      });
    }
    return false;
  });
}
