/**
 * Ruta de un alta del formulario público, DERIVADA (sin columna propia) de la versión de la política y
 * de `situation`:
 *  - SPACE_REQUEST: solicitud de un espacio de prueba. Solo con una política que la ofrece (v8 en
 *    adelante) y si la persona dice que pasa consulta (SELF_EMPLOYED o PRACTICE).
 *  - WAITLIST: lista de espera. STUDENT u OTHER, cualquier alta con una política anterior a la v8
 *    (su casilla no consentía tramitar un espacio) y las filas suprimidas (situation null).
 *
 * Copia del tipo en packages/contracts/src/waitlist.ts (WaitlistRoute). Si cambias uno, cambia el otro.
 */
export type WaitlistRoute = 'SPACE_REQUEST' | 'WAITLIST';

/** Versiones de la política cuya casilla cubre la solicitud de un espacio de prueba. */
export const SPACE_REQUEST_POLICY_VERSIONS: readonly string[] = ['lista-espera-v8'];

/** Situaciones que, con una política que lo ofrece, son una solicitud de espacio. */
export const SPACE_REQUEST_SITUATIONS: readonly string[] = ['SELF_EMPLOYED', 'PRACTICE'];

export function waitlistRoute(privacyPolicyVersion: string, situation: string | null | undefined): WaitlistRoute {
  return SPACE_REQUEST_POLICY_VERSIONS.includes(privacyPolicyVersion) && !!situation && SPACE_REQUEST_SITUATIONS.includes(situation)
    ? 'SPACE_REQUEST'
    : 'WAITLIST';
}
