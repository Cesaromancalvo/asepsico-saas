import type { Prisma } from '@prisma/client';

/**
 * Serializa, hasta el fin de la transacción, el cierre de una sesión y la emisión de su siguiente
 * refresh token. La clave es la familia (una por inicio de sesión): no bloquea a otras sesiones.
 * $executeRaw y no $queryRaw: la función devuelve void, que Prisma no sabe deserializar.
 */
export async function lockAuthSession(tx: Pick<Prisma.TransactionClient, '$executeRaw'>, family: string) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`asepsico:auth-session:${family}`}, 0))`;
}
