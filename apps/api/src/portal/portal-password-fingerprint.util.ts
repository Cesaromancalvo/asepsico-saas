import { createHmac, timingSafeEqual } from 'crypto';
import { getPortalJwtSecret } from './portal-jwt-secret.util';

/**
 * Huella de la contraseña guardada que lleva el token del portal (claim `pwf`): al cambiar la
 * contraseña cambia la huella y los tokens emitidos antes dejan de valer. Es un HMAC con la clave del
 * portal: del token no se puede sacar el hash. El prefijo separa este uso de la firma del token.
 */
export function portalPasswordFingerprint(accountId: string, passwordHash: string): string {
  return createHmac('sha256', getPortalJwtSecret()).update(`portal-password:v1:${accountId}:${passwordHash}`).digest('base64url');
}

/** Sin huella, o con otra, no coincide. */
export function matchesPortalPassword(fingerprint: unknown, accountId: string, passwordHash: unknown): boolean {
  if (typeof fingerprint !== 'string' || typeof passwordHash !== 'string' || !passwordHash) return false;
  const received = Buffer.from(fingerprint);
  const expected = Buffer.from(portalPasswordFingerprint(accountId, passwordHash));
  return received.length === expected.length && timingSafeEqual(received, expected);
}
