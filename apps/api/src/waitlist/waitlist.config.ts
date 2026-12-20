import { createHmac } from 'node:crypto';

/**
 * Configuración de la lista de espera pública (POST /api/v1/public/waitlist).
 *
 * Variables de entorno:
 *  - WAITLIST_ALLOWED_ORIGINS: orígenes (esquema://host[:puerto], sin ruta) que pueden llamar al
 *    endpoint desde el navegador, separados por comas. Vacío = asepsico.es y www.asepsico.es.
 *    En producción solo se admite https.
 *  - WAITLIST_SECRET: secreto (>= 32 caracteres) del que se derivan, por separado, la clave del
 *    hash de deduplicación del email y la de firma del token de formulario. Obligatorio en
 *    producción (la API no arranca sin él). Cambiarlo rompe la deduplicación de las altas previas.
 *  - WAITLIST_V7_ACCEPTED_UNTIL: fin de la transición de la política lista-espera-v7 tras publicar la
 *    v8 (opcional, ISO 8601 con zona, máx. 7 días desde el arranque y nunca después del tope fijo del
 *    31/12/2026 23:59:59 hora peninsular; ver waitlistTransitionUntil). Sin ella, la v7 está retirada.
 *  - WAITLIST_V5_ACCEPTED_UNTIL y WAITLIST_V6_ACCEPTED_UNTIL: RETIRADAS (la v5 y la v6 ya no se aceptan
 *    nunca). Si siguen puestas se IGNORAN, sea cual sea su valor: no amplían lo aceptado ni impiden
 *    arrancar; al arrancar solo se registra un aviso con el nombre de la variable (nunca su valor) para
 *    que se borre en Render (ver retiredWaitlistEnvVarsSet).
 */

export const WAITLIST_PATH = '/api/v1/public/waitlist';

export const DEFAULT_WAITLIST_ORIGINS = ['https://asepsico.es', 'https://www.asepsico.es'];

/**
 * Versiones de la política de privacidad de la lista de espera que la API acepta. La landing
 * envía la versión que ha mostrado y se guarda tal cual. Al publicar una política nueva: añadir
 * su versión aquí (y en packages/contracts), desplegar la API y DESPUÉS la landing; retirar la
 * anterior (pasarla a RETIRED_WAITLIST_PRIVACY_POLICY_VERSIONS) cuando acabe su transición.
 *
 * Vigente: lista-espera-v8 (oferta «Pide tu espacio de prueba», aprobada por el Jefe el 20/12/2026;
 * texto de Lex Psi pendiente del abogado humano). Un mismo formulario con dos rutas, derivadas de
 * `situation` (waitlist-route.ts, sin columna nueva):
 *  - SELF_EMPLOYED o PRACTICE → solicitud de un espacio de prueba (SPACE_REQUEST).
 *  - STUDENT u OTHER → lista de espera (WAITLIST).
 * Teléfono OPCIONAL: si llega, se valida (WAITLIST_PHONE_INVALID), se normaliza a E.164 y se cifra, y
 * se guarda PHONE_AND_EMAIL; si no llega (o llega vacío), EMAIL_ONLY. Así se mantiene el invariante
 * «PHONE_AND_EMAIL ⇔ teléfono» de las filas activas. contactPreference no se ofrece: si llega →
 * WAITLIST_CONTACT_PREFERENCE_NOT_OFFERED.
 *
 * Transición (WAITLIST_POLICY_TRANSITIONS), mismo mecanismo que v5→v6→v7: la v7 (09/11/2026) solo se
 * acepta, con SUS reglas (teléfono obligatorio, PHONE_AND_EMAIL y SIEMPRE ruta WAITLIST: su casilla no
 * consentía tramitar un espacio), mientras lo diga WAITLIST_V7_ACCEPTED_UNTIL y nunca después del tope
 * fijo. Pasada la fecha, sin variable o mal escrita → WAITLIST_POLICY_VERSION_RETIRED.
 *
 * Ninguna versión ofrece comunicaciones comerciales (commercialConsentRequested=true →
 * WAITLIST_COMMERCIAL_NOT_OFFERED).
 */
export const CURRENT_WAITLIST_PRIVACY_POLICY_VERSION = 'lista-espera-v8';
export const ACCEPTED_WAITLIST_PRIVACY_POLICY_VERSIONS = ['lista-espera-v7', 'lista-espera-v8'] as const;

/**
 * Versiones retiradas (condición 3 de Argos, 27/10/2026; retiradas cuando la landing publicada ya
 * enviaba la v5). Un alta NUEVA con ellas → 400 WAITLIST_POLICY_VERSION_RETIRED. Las filas ya
 * guardadas con estas versiones no cambian. Sus textos siguen archivados en
 * /privacidad-lista-espera/v1/ a /v6/.
 *  - lista-espera-v1: 29/09/2026, Google Forms (nunca se aceptó en esta API).
 *  - lista-espera-v2: 16/10/2026 a 17/10/2026, con casilla opcional de comunicaciones comerciales.
 *  - lista-espera-v3: 17/10/2026 a 22/10/2026, sin comunicaciones comerciales.
 *  - lista-espera-v4: 22/10/2026 a 27/10/2026, panel web privado y aviso interno de altas.
 *  - lista-espera-v5: 27/10/2026 a 12/11/2026 (con su transición), teléfono obligatorio.
 *  - lista-espera-v6: 03/11/2026 a 15/11/2026 (con su transición), preferencia de contacto.
 */
export const RETIRED_WAITLIST_PRIVACY_POLICY_VERSIONS = [
  'lista-espera-v1',
  'lista-espera-v2',
  'lista-espera-v3',
  'lista-espera-v4',
  'lista-espera-v5',
  'lista-espera-v6',
] as const;

/**
 * Variables de transición de versiones ya retiradas. Se ignoran (su valor no se interpreta ni se registra): solo
 * sirven para avisar al arrancar de que siguen puestas en el entorno y conviene borrarlas.
 */
export const RETIRED_WAITLIST_TRANSITION_ENV_VARS = ['WAITLIST_V5_ACCEPTED_UNTIL', 'WAITLIST_V6_ACCEPTED_UNTIL'] as const;

/** Nombres de las variables retiradas que siguen puestas (no vacías). Nunca devuelve sus valores. */
export function retiredWaitlistEnvVarsSet(env: NodeJS.ProcessEnv = process.env): string[] {
  return RETIRED_WAITLIST_TRANSITION_ENV_VARS.filter((name) => (env[name] ?? '').trim() !== '');
}

/** Plazo máximo de cualquier transición (Lex Psi, §1.4 de la v6: 7 días desde la publicación de la nueva). */
export const WAITLIST_TRANSITION_MAX_DAYS = 7;

export type TransitionalWaitlistPolicyVersion = 'lista-espera-v7';

interface WaitlistPolicyTransition {
  /** Variable de entorno con el fin de la transición (ISO 8601 con zona). */
  envVar: 'WAITLIST_V7_ACCEPTED_UNTIL';
  /** Tope fijo: a partir de aquí la versión nunca se acepta, diga lo que diga la variable. */
  hardEnd: Date;
}

/** Versiones en transición. Al acabar una: quitarla de aquí y pasarla a RETIRED_…. */
export const WAITLIST_POLICY_TRANSITIONS: Readonly<Record<TransitionalWaitlistPolicyVersion, WaitlistPolicyTransition>> = {
  // Se abre al publicar la v8 (antes del 24/12/2026). Tope fijo (como la v5 y la v6): un reinicio con
  // la variable movida no la alarga más allá del 31/12/2026 a las 23:59 (hora peninsular).
  'lista-espera-v7': { envVar: 'WAITLIST_V7_ACCEPTED_UNTIL', hardEnd: new Date('2026-12-31T23:59:59+01:00') },
};

export function isTransitionalWaitlistPolicyVersion(version: string): version is TransitionalWaitlistPolicyVersion {
  return Object.prototype.hasOwnProperty.call(WAITLIST_POLICY_TRANSITIONS, version);
}

const ISO_WITH_ZONE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

/**
 * Fin de la transición de una versión, tal como lo dice su variable (p. ej.
 * WAITLIST_V7_ACCEPTED_UNTIL=2026-12-29T23:59:59+01:00). Sin la variable (o vacía) → null: la versión
 * queda retirada, que es el valor seguro. Una fecha mal escrita lanza InvalidWaitlistConfigError (al
 * arrancar, assertWaitlistConfig impide que la API se levante). No aplica el tope fijo (hardEnd).
 */
export function waitlistTransitionUntil(version: TransitionalWaitlistPolicyVersion, env: NodeJS.ProcessEnv = process.env): Date | null {
  const { envVar } = WAITLIST_POLICY_TRANSITIONS[version];
  const raw = env[envVar]?.trim();
  if (!raw) return null;
  if (!ISO_WITH_ZONE.test(raw)) {
    throw new InvalidWaitlistConfigError(`${envVar} debe ser una fecha ISO 8601 con zona horaria (p. ej. 2026-12-29T23:59:59+01:00)`);
  }
  const until = new Date(raw);
  if (Number.isNaN(until.getTime())) throw new InvalidWaitlistConfigError(`${envVar} no es una fecha válida`);
  return until;
}

/**
 * Cada variable de transición: bien escrita y a 7 días como máximo del arranque (para que nadie alargue
 * una transición por error). Una fecha ya pasada es válida (la versión queda retirada).
 */
function assertTransitions(env: NodeJS.ProcessEnv, now: Date): void {
  for (const version of Object.keys(WAITLIST_POLICY_TRANSITIONS) as TransitionalWaitlistPolicyVersion[]) {
    const until = waitlistTransitionUntil(version, env);
    if (until && until.getTime() > now.getTime() + WAITLIST_TRANSITION_MAX_DAYS * 24 * 60 * 60_000) {
      const { envVar } = WAITLIST_POLICY_TRANSITIONS[version];
      throw new InvalidWaitlistConfigError(`${envVar} no puede estar a más de ${WAITLIST_TRANSITION_MAX_DAYS} días (transición de la política ${version})`);
    }
  }
}

/**
 * ¿Se acepta hoy un alta NUEVA con esta versión? La vigente (v8) siempre; la v7 solo antes del fin que
 * diga WAITLIST_V7_ACCEPTED_UNTIL y antes de su tope fijo; cualquier otra, nunca. Una variable mal
 * escrita cuenta como «sin transición» (nunca amplía lo aceptado).
 */
export function isWaitlistPolicyVersionAccepted(version: string, now: Date = new Date(), env: NodeJS.ProcessEnv = process.env): boolean {
  if (version === CURRENT_WAITLIST_PRIVACY_POLICY_VERSION) return true;
  if (!isTransitionalWaitlistPolicyVersion(version)) return false;
  let until: Date | null;
  try {
    until = waitlistTransitionUntil(version, env);
  } catch {
    return false;
  }
  if (until === null || now.getTime() >= until.getTime()) return false;
  return now.getTime() < WAITLIST_POLICY_TRANSITIONS[version].hardEnd.getTime();
}

/** Tiempo mínimo entre pedir el token de formulario y enviarlo (un humano tarda más). */
export const WAITLIST_FORM_MIN_SECONDS = 3;
/** Caducidad del token de formulario. */
export const WAITLIST_FORM_MAX_AGE_SECONDS = 2 * 60 * 60;

/** Rate limit por IP (req.ip, que depende de TRUST_PROXY). Envíos: 5 cada 10 min (no cambia). */
export const WAITLIST_SUBMIT_THROTTLE = { default: { limit: 5, ttl: 10 * 60_000 } };
/**
 * Tokens de formulario: 80 cada 10 min por IP (Argos, 21/10/2026, arreglo de la landing). Emitir
 * un token es barato y sin estado (HMAC, sin BD ni cookies); el límite que protege es el de envíos.
 */
export const WAITLIST_TOKEN_THROTTLE = { default: { limit: 80, ttl: 10 * 60_000 } };

export class InvalidWaitlistConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidWaitlistConfigError';
  }
}

export function parseWaitlistOrigins(raw: string | undefined, nodeEnv: string | undefined): string[] {
  const value = (raw ?? '').trim();
  if (!value) return [...DEFAULT_WAITLIST_ORIGINS];
  const entries = value.split(',').map((entry) => entry.trim());
  if (entries.some((entry) => entry === '')) {
    throw new InvalidWaitlistConfigError('WAITLIST_ALLOWED_ORIGINS contiene entradas vacías (comas sobrantes)');
  }
  return entries.map((entry) => {
    let url: URL;
    try {
      url = new URL(entry);
    } catch {
      throw new InvalidWaitlistConfigError(`WAITLIST_ALLOWED_ORIGINS: "${entry}" no es un origen válido`);
    }
    if (entry === '*' || url.origin !== entry.replace(/\/$/, '')) {
      throw new InvalidWaitlistConfigError(`WAITLIST_ALLOWED_ORIGINS: "${entry}" debe ser solo esquema://host[:puerto], sin ruta ni comodines`);
    }
    if (url.protocol !== 'https:' && (nodeEnv === 'production' || url.protocol !== 'http:')) {
      throw new InvalidWaitlistConfigError(`WAITLIST_ALLOWED_ORIGINS: "${entry}" debe usar https (http solo fuera de producción)`);
    }
    return url.origin;
  });
}

export function waitlistAllowedOrigins(env: NodeJS.ProcessEnv = process.env): string[] {
  return parseWaitlistOrigins(env.WAITLIST_ALLOWED_ORIGINS, env.NODE_ENV);
}

const DEV_SECRET = 'development-only-waitlist-secret-not-for-production';

function waitlistSecret(env: NodeJS.ProcessEnv = process.env): string {
  const secret = env.WAITLIST_SECRET?.trim();
  if (!secret) {
    if (env.NODE_ENV === 'production') throw new InvalidWaitlistConfigError('WAITLIST_SECRET es obligatorio en producción');
    return DEV_SECRET;
  }
  if (secret.length < 32) throw new InvalidWaitlistConfigError('WAITLIST_SECRET debe tener al menos 32 caracteres');
  return secret;
}

/** Subclave independiente por propósito (no se reutiliza la misma clave para hash y firma). */
export function waitlistSubkey(purpose: 'email-hash-v1' | 'form-token-v1', env: NodeJS.ProcessEnv = process.env): Buffer {
  return createHmac('sha256', waitlistSecret(env)).update(`asepsico-waitlist:${purpose}`).digest();
}

/**
 * Comprueba toda la configuración; se llama al arrancar para fallar pronto en producción (también la
 * variable de transición de la v7: formato y máx. 7 días). Las variables
 * retiradas (RETIRED_WAITLIST_TRANSITION_ENV_VARS) no se comprueban: puestas o no, con cualquier valor,
 * nunca impiden arrancar.
 */
export function assertWaitlistConfig(env: NodeJS.ProcessEnv = process.env, now: Date = new Date()): void {
  waitlistAllowedOrigins(env);
  waitlistSubkey('email-hash-v1', env);
  assertTransitions(env, now);
}
