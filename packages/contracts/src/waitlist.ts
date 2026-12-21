/**
 * Contrato de la lista de espera pública (landing estática apps/landing → API).
 * Implementación: apps/api/src/waitlist/. Guía para la landing: docs/WAITLIST_API.md.
 *
 * {API}: configurable en la landing; host a confirmar por Dora (asepsico-api.onrender.com sin verificar).
 *
 * Flujo (sin cookies, sin credenciales, fetch con mode "cors"):
 *  1. GET  {API}/api/v1/public/waitlist/form-token  → 200 WaitlistFormTokenResponse
 *     (la landing lo pide al cargar la portada para despertar la API; ver docs/WAITLIST_API.md).
 *  2. POST {API}/api/v1/public/waitlist  (Content-Type: application/json, body WaitlistSubmitRequest)
 *     → 202 WaitlistAcceptedResponse  (alta nueva, email repetido y honeypot: respuesta idéntica;
 *       un email repetido NO cambia nada de la alta existente)
 *     → 400 validación (NestJS: { statusCode, message: string[], error }) o WaitlistErrorResponse
 *     → 413 cuerpo > 16 KB · 415 no es application/json
 *     → 403 origen no permitido · 429 demasiados intentos desde esta IP · 5xx error del servidor
 */

export type WaitlistSituation = 'SELF_EMPLOYED' | 'PRACTICE' | 'STUDENT' | 'OTHER';
/** NOT_SAID = "Prefiero no decirlo". */
export type WaitlistSource = 'INSTAGRAM' | 'COLLEAGUE' | 'PROFESSIONAL_COLLEGE' | 'SEARCH_ENGINE' | 'OTHER' | 'NOT_SAID';

/**
 * Ruta de un alta, DERIVADA de la versión y de `situation` (sin campo propio; copia en
 * apps/api/src/waitlist/waitlist-route.ts):
 *  - SPACE_REQUEST: solicitud de un espacio de prueba (lista-espera-v8 con SELF_EMPLOYED o PRACTICE).
 *  - WAITLIST: lista de espera (STUDENT u OTHER, y cualquier alta con una política anterior a la v8).
 */
export type WaitlistRoute = 'SPACE_REQUEST' | 'WAITLIST';

/**
 * Versión de la política que muestra (y envía) la landing: la v8 (oferta «Pide tu espacio de prueba»,
 * aprobada el 20/12/2026; teléfono opcional y dos rutas según `situation`). scripts/check-landing-form.mjs
 * exige que coincidan.
 *
 * La API (apps/api/src/waitlist/waitlist.config.ts) acepta:
 *  - lista-espera-v8 (vigente): teléfono OPCIONAL (si llega, válido; se guarda PHONE_AND_EMAIL; si no,
 *    EMAIL_ONLY) y SIN contactPreference (si llega → 400 WAITLIST_CONTACT_PREFERENCE_NOT_OFFERED).
 *  - lista-espera-v7 solo durante su transición (WAITLIST_V7_ACCEPTED_UNTIL, máx. 7 días y nunca
 *    después del 31/12/2026 23:59:59 hora peninsular), con sus reglas: teléfono obligatorio y siempre
 *    ruta WAITLIST. Fuera de la transición → 400 WAITLIST_POLICY_VERSION_RETIRED.
 * Retiradas v1–v6: 400 WAITLIST_POLICY_VERSION_RETIRED.
 * Al cambiarla: API → política nueva → landing.
 */
export const WAITLIST_PRIVACY_POLICY_VERSION = 'lista-espera-v8';
/** Versión vigente en la API (la que envía la landing). */
export const WAITLIST_CURRENT_API_POLICY_VERSION = 'lista-espera-v8';

/**
 * Preferencia de contacto de cada alta. Solo la v6 (retirada) dejaba elegirla, sin valor por defecto
 * (consentimiento previo a las llamadas, art. 66.1.b LGTel); las altas v7 se guardan PHONE_AND_EMAIL y las v8,
 * PHONE_AND_EMAIL si dan teléfono y EMAIL_ONLY si no.
 * PHONE_AND_EMAIL = «Por teléfono y por email»; EMAIL_ONLY = «Solo por email».
 */
export type WaitlistContactPreference = 'PHONE_AND_EMAIL' | 'EMAIL_ONLY';

export interface WaitlistFormTokenResponse {
  formToken: string;
  /** Segundos mínimos entre pedir el token y enviar el formulario. */
  minSeconds: number;
}

export interface WaitlistSubmitRequest {
  /** 2–120 caracteres. */
  name: string;
  /** Email válido, máx. 254. */
  email: string;
  /** SELF_EMPLOYED o PRACTICE → solicitud de espacio; STUDENT u OTHER → lista de espera (ver WaitlistRoute). */
  situation: WaitlistSituation;
  /** No se envía con la v8 ni con la v7 (si llega, 400 WAITLIST_CONTACT_PREFERENCE_NOT_OFFERED). Solo la usaba la v6, retirada. */
  contactPreference?: WaitlistContactPreference;
  /**
   * Teléfono tal como lo teclea la persona (string, máx. 25 caracteres); la API lo valida y lo
   * normaliza a E.164. v8: OPCIONAL (omitirlo o vacío = sin teléfono; si llega, tiene que ser válido). v7: OBLIGATORIO. Se ignoran espacios, puntos, guiones y paréntesis. Se aceptan:
   *  - España: 9 dígitos de móvil (6xx, 71x–74x) o fijo geográfico (8[1-8]x, 9[1-8]x), con o sin
   *    +34 / 0034 / 34. Se rechazan 70x, 80x y 90x (tarificación especial y servicios).
   *  - Internacional: «+» o «00», prefijo distinto de 34 y 8–15 dígitos en total.
   * Errores (400 WaitlistErrorResponse): WAITLIST_PHONE_REQUIRED (falta o vacío cuando es obligatorio: solo v7),
   * WAITLIST_PHONE_INVALID (formato). Un phone
   * que no sea string o con más de 25 caracteres da el 400 de validación genérico (message nombra «phone»).
   */
  phone?: string;
  /**
   * Opcional, máx. 500. La landing manda una opción ("Un programa de gestión de consultas",
   * "Excel / hojas de cálculo", "Papel / agenda", "Nada todavía", "Otra") o "Otra: <texto>" (texto de
   * máx. 100). Las altas antiguas pueden tener las opciones anteriores, con nombres de terceros.
   */
  tools?: string;
  /** Opcional, entero 1–500. */
  professionalsCount?: number;
  /** Opcional. */
  source?: WaitlistSource;
  /** Debe ser exactamente true (si no, 400). */
  privacyAccepted: true;
  privacyPolicyVersion: typeof WAITLIST_CURRENT_API_POLICY_VERSION;
  /**
   * La landing ya no lo envía (sin casilla de novedades); la API lo sigue aceptando y, si falta, guarda false.
   * Casilla opcional de comunicaciones comerciales. Por defecto false. Solo registra la SOLICITUD:
   * el consentimiento válido requiere doble opt-in por email (manual, fuera del formulario).
   */
  commercialConsentRequested?: boolean;
  /** El de GET /form-token. */
  formToken: string;
  /** Honeypot: input oculto (no display:none ni type=hidden), siempre vacío para un humano. */
  website?: string;
}

export interface WaitlistAcceptedResponse {
  status: 'accepted';
}

export interface WaitlistErrorResponse {
  statusCode: 400;
  /**
   * TOO_FAST: esperar minSeconds y reintentar. TOKEN_INVALID: pedir otro token y reintentar.
   * PHONE_REQUIRED / PHONE_INVALID: error junto al campo teléfono (la API no devuelve el valor).
   * PHONE_NOT_ALLOWED y CONTACT_PREFERENCE_REQUIRED: eran solo de la v6 (retirada); la API ya no los
   * emite. Se mantienen en el tipo para que la landing los siga tratando como error genérico.
   * CONTACT_PREFERENCE_NOT_OFFERED: preferencia con la v8 o la v7 (formulario y versión no casan).
   * POLICY_VERSION_RETIRED: privacyPolicyVersion es una versión retirada (v1–v6, o la v7 fuera de su transición), p. ej. una página
   * antigua en caché: pedir que recargue la página.
   * COMMERCIAL_NOT_OFFERED: casilla comercial con una política que no la ofrece.
   */
  code:
    | 'WAITLIST_FORM_TOO_FAST'
    | 'WAITLIST_FORM_TOKEN_INVALID'
    | 'WAITLIST_PHONE_REQUIRED'
    | 'WAITLIST_PHONE_INVALID'
    | 'WAITLIST_PHONE_NOT_ALLOWED'
    | 'WAITLIST_CONTACT_PREFERENCE_REQUIRED'
    | 'WAITLIST_CONTACT_PREFERENCE_NOT_OFFERED'
    | 'WAITLIST_POLICY_VERSION_RETIRED'
    | 'WAITLIST_COMMERCIAL_NOT_OFFERED';
  message: string;
}
