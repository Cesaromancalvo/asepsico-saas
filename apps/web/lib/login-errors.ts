/**
 * Límite de peticiones de la API (429) al iniciar sesión, en el acceso del personal y en el del portal.
 * La API lo contesta en inglés («ThrottlerException: Too Many Requests»). Es por conexión, no por cuenta:
 * decirlo no da pistas de si la cuenta existe.
 */
const TOO_MANY_LOGINS = 'Demasiados intentos seguidos. Espera un minuto y vuelve a probar.';

/** Texto para la persona cuando la API rechaza el inicio de sesión. */
export function loginErrorMessage(status: number, message: string): string {
  return status === 429 ? TOO_MANY_LOGINS : message;
}
