/** Tipo de sesión tal como lo manda la API (enum SessionType) y cómo se lee en pantalla. */
export const SESSION_TYPE_LABEL = {
  INDIVIDUAL: 'Individual',
  COUPLE: 'Pareja',
  FAMILY: 'Familiar',
  GROUP: 'Grupal',
  FOLLOW_UP: 'Seguimiento',
  ASSESSMENT: 'Evaluación',
} as const;

/** Nunca el código en mayúsculas: un tipo que la web aún no conoce se lee «Sesión». */
export function sessionTypeLabel(type?: string | null): string {
  return (SESSION_TYPE_LABEL as Record<string, string>)[type ?? ''] ?? 'Sesión';
}
