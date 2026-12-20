/**
 * E1 · Espacio de prueba listo para mirar (piloto demo). Todos los endpoints son SOLO del OWNER del
 * espacio; cualquier otro rol recibe 403 (salvo GET /sample-data/first-steps: visible=false). Los datos de ejemplo son pacientes inventados (isDemo).
 * Fuera del entorno del piloto demo (DEMO_ENVIRONMENT distinto de "true") las tres rutas dan 404.
 */

/** GET /sample-data — estado de los datos de ejemplo del espacio (sin contenido clínico). */
export interface SampleDataStatusContract {
  /** true si al registrarse se cargaron los datos de ejemplo (aunque después se hayan borrado). */
  loaded: boolean;
  loadedAt: string | null;
  clearedAt: string | null;
  /** Pacientes de ejemplo que siguen en el espacio (0 tras borrarlos). */
  samplePatients: number;
  /** Paciente de prueba con acceso al portal, si sigue existiendo. Sin correo ni contraseña. */
  portalPatient: { patientId: string; firstName: string; lastName: string } | null;
}

/**
 * POST /sample-data/portal-access — genera una contraseña temporal NUEVA para el paciente de prueba
 * y la devuelve UNA sola vez (Cache-Control: no-store). La anterior deja de valer. El portal pedirá
 * cambiarla al entrar. Nunca se guarda en claro ni va a logs, correos o auditoría.
 * 404 SAMPLE_PORTAL_PATIENT_NOT_FOUND si ya no hay paciente de prueba con portal; 409
 * SAMPLE_PORTAL_ACCESS_MODE_NOT_ALLOWED si su modo de acceso al portal ya no admite su propia cuenta.
 */
export interface SamplePortalAccessContract {
  patientId: string;
  firstName: string;
  lastName: string;
  email: string;
  temporaryPassword: string;
  mustChangePassword: true;
}

/** POST /sample-data/clear — cuerpo obligatorio: confirmación explícita. */
export interface ClearSampleDataRequestContract { confirm: true; }

/**
 * Respuesta de POST /sample-data/clear. 409 SAMPLE_DATA_NOT_PURGEABLE si hay facturas emitidas
 * de pacientes de ejemplo (no se borra nada).
 */
export interface ClearSampleDataResultContract {
  clearedAt: string;
  deleted: { patients: number; sessions: number; processes: number };
}

export type SampleDataErrorCode = 'SAMPLE_DATA_NOT_PURGEABLE' | 'SAMPLE_PORTAL_PATIENT_NOT_FOUND' | 'SAMPLE_PORTAL_ACCESS_MODE_NOT_ALLOWED';

/**
 * GET /sample-data/first-steps — tarjeta «Tres cosas para probar» de Mi jornada (arreglo 2).
 * Lo decide el servidor: 404 fuera del piloto demo (DEMO_ENVIRONMENT distinto de "true"); para
 * cualquier rol que no sea OWNER, o sin datos de ejemplo (no cargados o ya borrados), visible=false y
 * la web enseña su inicio normal. Con visible=true, la web muestra la tarjeta, oculta «Primeros
 * pasos» y mantiene visible el aviso «No metas datos de pacientes reales».
 * Cache-Control: no-store. No trae contenido clínico: los nombres de la tarjeta son textos fijos.
 */
export interface SampleFirstStepsContract {
  visible: boolean;
  /** Acciones del PROPIO usuario desde que se cargaron los datos de ejemplo. null si visible=false. */
  steps: {
    /** Ha movido o creado una cita en la agenda. */
    agenda: boolean;
    /** Ha revisado una tarea entregada (la ha dado por buena o ha pedido cambios). */
    taskReview: boolean;
    /** Ha generado el acceso del paciente de prueba (POST /sample-data/portal-access). */
    portal: boolean;
  } | null;
  /**
   * URL fija de entrada al portal del paciente, para el QR. SOLO la URL: el QR nunca lleva la
   * contraseña temporal, el email ni ningún token. null si visible=false o si no está configurada.
   */
  portalUrl: string | null;
}

/**
 * POST /sample-data/redate (sin cuerpo; JWT + x-csrf-token; solo OWNER, 403 al resto; 404 fuera del
 * piloto demo). La web lo llama al abrir Mi jornada ANTES de cargar la agenda: el servidor decide si
 * hay que mover las citas de los pacientes de ejemplo al día de entrada. Idempotente: si ya están al
 * día, no hay datos de ejemplo o hay una solicitud del portal pendiente, redated=false sin cambios.
 */
export interface SampleRedateResultContract {
  redated: boolean;
  /** Días que se han movido las citas (0 si no se ha movido nada). */
  shiftDays: number;
  /** Citas movidas. */
  sessions: number;
}
