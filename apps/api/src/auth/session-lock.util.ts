import type { Prisma } from '@prisma/client';

/**
 * Serializa, hasta el fin de la transacción, el cierre de una sesión y la emisión de su siguiente
 * refresh token. La clave es la familia (una por inicio de sesión): no bloquea a otras sesiones.
 * $executeRaw y no $queryRaw: la función devuelve void, que Prisma no sabe deserializar.
 */
export async function lockAuthSession(tx: Pick<Prisma.TransactionClient, '$executeRaw'>, family: string) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`asepsico:auth-session:${family}`}, 0))`;
}

/**
 * Versión de credenciales confirmada del usuario, que ya no puede cambiar hasta el fin de la
 * transacción: el cambio de contraseña (o de MFA) en curso termina antes, o espera a que esta acabe.
 * FOR SHARE: las renovaciones de otras sesiones de la misma persona no se esperan entre sí.
 * null si el usuario ya no existe.
 */
export async function lockTokenVersion(tx: Pick<Prisma.TransactionClient, '$queryRaw'>, userId: string): Promise<number | null> {
  const rows = await tx.$queryRaw<Array<{ tokenVersion: number }>>`SELECT "tokenVersion" FROM "User" WHERE "id" = ${userId} FOR SHARE`;
  return rows[0]?.tokenVersion ?? null;
}
