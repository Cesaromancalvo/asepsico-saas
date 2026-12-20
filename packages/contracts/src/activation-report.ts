/**
 * Informe de activación del E1 (solo PLATFORM_ADMIN). Implementación: apps/api/src/platform/.
 *
 *  - GET /api/v1/admin/activation → 200 ActivationReportContract (Cache-Control: no-store).
 *    404 como una ruta inexistente para cualquiera que no sea PLATFORM_ADMIN (también OWNER de un
 *    espacio), con E1_ACTIVATION_REPORT_ENABLED distinto de "true" (apagado hasta que Lex actualice
 *    las condiciones del E1) o fuera del piloto demo. Cada consulta queda auditada
 *    (PLATFORM_ACTIVATION_VIEWED).
 *
 * Solo lectura: sin exportación, sin envío por correo. La web no guarda la respuesta en
 * localStorage, sessionStorage, IndexedDB ni analítica, ni la pone en la URL.
 * Lista cerrada de campos (revisión Argos 20/12): cualquier campo nuevo pasa por Argos.
 */

/** REGISTERED → VERIFIED (2FA activa) → EXPLORING (ha hecho algo) → ACTIVATED → ACTIVATED_WEEK2. */
export type ActivationPhase = 'REGISTERED' | 'VERIFIED' | 'EXPLORING' | 'ACTIVATED' | 'ACTIVATED_WEEK2';

/**
 * Una fila por espacio de prueba con datos de ejemplo (sin los del propio Jefe ni los purgados).
 * Activada = en los 7 días desde el alta: abre el portal como paciente, revisa una tarea entregada y
 * entra al menos 2 días distintos. Pasados 30 días desde el alta (windowClosed=true) solo quedan
 * alias, alta y fase; el resto llega a null.
 */
export interface ActivationReportRowContract {
  /** Código correlativo por orden de alta («E1-07»). La correspondencia con la persona solo está en el tracker privado de Iris. */
  alias: string;
  /** YYYY-MM-DD (Europe/Madrid). */
  registeredOn: string;
  phase: ActivationPhase;
  windowClosed: boolean;
  mfaEnabled: boolean | null;
  /** Días distintos con acceso de la titular dentro de la ventana. */
  activeDays: number | null;
  /** Ha vuelto entre el día 8 y el 14. */
  returnedWeek2: boolean | null;
  portalOpened: boolean | null;
  taskReviewed: boolean | null;
  /** Citas creadas, movidas o con cambio de estado. */
  agendaActions: number | null;
  messagesSent: number | null;
  /** Ha borrado los datos de ejemplo («empezar de cero»): señal de intención y de riesgo de datos reales. */
  startedFromScratch: boolean | null;
}

export interface ActivationReportContract {
  /** YYYY-MM-DD (Europe/Madrid). */
  generatedOn: string;
  windowDays: 30;
  activationDays: 7;
  rows: ActivationReportRowContract[];
}
