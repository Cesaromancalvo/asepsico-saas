/** Lo que contesta CsrfGuard en la API (sin `code`). Si allí cambia el texto, test/csrf-rejected.spec.tsx falla. */
export const CSRF_REJECTED = 'Token CSRF inválido o ausente';

/**
 * La API ha rechazado la petición, sin hacer nada, porque falta la cookie CSRF o ya no es la buena. Para quien
 * usa la aplicación es una sesión que hay que renovar, no un permiso que le falte. No consume la respuesta.
 */
export async function isCsrfRejection(response: Response): Promise<boolean> {
  if (response.status !== 403) return false;
  const body = (await response.clone().json().catch(() => null)) as { message?: unknown } | null;
  return body?.message === CSRF_REJECTED;
}
