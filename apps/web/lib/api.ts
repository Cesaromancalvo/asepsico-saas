import { MAYBE_SAVED, NO_CONNECTION, orConnectionError, serverErrorMessage } from './connection';
import { isCsrfRejection } from './csrf';
import { currentPath, loginHref, skipsLoginRedirect, sessionEndedLoginHref, termsHref } from './login-redirect';
import { sameOwner } from './session-owner';
import { oneTabAtATime } from './tab-lock';

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000/api/v1';

function readCookie(name: string): string | null {
  if (typeof document === 'undefined') return null;
  const match = document.cookie.match(new RegExp(`(?:^|; )${name}=([^;]*)`));
  return match ? decodeURIComponent(match[1]) : null;
}

async function request<T>(path: string, init: RequestInit = {}): Promise<Response> {
  const csrfToken = readCookie('csrf_token');
  const isMutation = !!init.method && init.method.toUpperCase() !== 'GET';
  return orConnectionError(fetch(`${API_URL}${path}`, {
    ...init,
    credentials: 'include', // envía/recibe las cookies httpOnly de sesión
    headers: {
      'Content-Type': 'application/json',
      ...(isMutation && csrfToken ? { 'X-CSRF-Token': csrfToken } : {}),
      ...init.headers,
    },
  }), saves(path, init) ? MAYBE_SAVED : NO_CONNECTION);
}

/** Error de la API con el código HTTP, para que las pantallas distingan 401, 429, 400… */
export class ApiError extends Error {
  /** Cuerpo JSON de la respuesta de error (p. ej. `code` y `sessions` del 409 al cerrar un proceso). */
  body: Record<string, unknown> = {};

  constructor(message: string, readonly status: number, readonly code?: string) {
    super(message);
    this.name = 'ApiError';
  }
}

/** Código estable de la API (p. ej. REGISTRATION_NOT_ALLOWED) o undefined. */
export function apiErrorCode(err: unknown): string | undefined {
  return err instanceof ApiError ? err.code : undefined;
}

/** Pantalla a la que lleva el 428 TERMS_ACCEPTANCE_REQUIRED (condiciones nuevas sin aceptar). */
export const TERMS_PAGE = '/terms';

/**
 * Interceptor global del 428: la API bloquea a cada profesional (titular o miembro) hasta que
 * acepte las condiciones nuevas. Cualquier pantalla que lo reciba lleva a la de "Nuevas
 * condiciones" (salvo si ya está en ella). Solo se redirige una vez aunque lleguen varios 428 a la
 * vez (las pantallas lanzan varias peticiones en paralelo).
 */
let redirectingToTerms = false;

function redirectToTermsIfRequired(status: number, code: string | undefined) {
  if (status !== 428 || code !== 'TERMS_ACCEPTANCE_REQUIRED' || typeof window === 'undefined') return;
  if (window.location.pathname === TERMS_PAGE || redirectingToTerms) return;
  redirectingToTerms = true;
  // Tras aceptarlas se vuelve a la pantalla en la que estabas (`/terms?next=…`, validado).
  window.location.assign(termsHref(TERMS_PAGE, currentPath()));
}

/** Código del 401 de la API cuando el token está bien firmado pero la sesión ya no vale (baja del equipo, contraseña cambiada). */
export const SESSION_REVOKED = 'SESSION_REVOKED';
/** Login con el aviso de sesión terminada (la pantalla de login lo lee de la URL). Se le añade `next`. */
export const SESSION_REVOKED_LOGIN_URL = '/login?sesion=terminada';

/**
 * Interceptor global del 401 SESSION_REVOKED. Llega aquí solo cuando ya se intentó renovar la
 * sesión una vez (o la renovación falló, o la petición repetida sigue rechazada): no hay más
 * reintentos y se va al login con un aviso. Una sola redirección aunque fallen varias peticiones
 * en paralelo, y nunca desde el propio login (sin bucles).
 */
let redirectingToLogin = false;

function redirectToLoginIfRevoked(status: number, code: string | undefined) {
  if (status !== 401 || code !== SESSION_REVOKED || typeof window === 'undefined') return;
  if (skipsLoginRedirect(window.location.pathname) || redirectingToLogin) return;
  redirectingToLogin = true;
  window.location.assign(sessionEndedLoginHref(currentPath()));
}

/** Código (solo de la web) del error que se lanza cuando la sesión ha caducado durante un guardado. */
export const SESSION_EXPIRED = 'SESSION_EXPIRED';
export const SESSION_EXPIRED_MESSAGE =
  'Tu sesión ha caducado. Lo que has escrito sigue en pantalla: inicia sesión de nuevo y vuelve a guardar.';
/** Evento de ventana con el que la barra lateral muestra el aviso con el enlace «Iniciar sesión». */
export const SESSION_EXPIRED_EVENT = 'asepsico:session-expired';
/**
 * Si la navegación al login no llega a producirse (p. ej. la pantalla la cancela con
 * `beforeunload`), pasado este tiempo se libera la redirección y la petición falla con
 * SESSION_EXPIRED en lugar de quedarse colgada.
 */
export const LOGIN_REDIRECT_TIMEOUT_MS = 5000;

function sessionExpiredError(): ApiError {
  const error = new ApiError(SESSION_EXPIRED_MESSAGE, 401, SESSION_EXPIRED);
  error.body = { statusCode: 401, code: SESSION_EXPIRED };
  return error;
}

function isReadOnly(init: RequestInit): boolean {
  const method = (init.method ?? 'GET').toUpperCase();
  return method === 'GET' || method === 'HEAD';
}

/** `true` si la petición puede cambiar datos: sin respuesta no se sabe si lo hizo. Entrar y salir no guardan nada. */
function saves(path: string, init: RequestInit): boolean {
  return !isReadOnly(init) && !NO_REFRESH_PATHS.has(path) && path !== '/auth/logout';
}

/** `true` si en la pantalla actual un 401 sin sesión debe tratarse (área profesional, en el navegador). */
function handlesLostSession(): boolean {
  return typeof window !== 'undefined' && !skipsLoginRedirect(window.location.pathname);
}

/**
 * 401 de «no hay sesión» (sin cookie, o caducada y la renovación ha fallado) en una LECTURA del
 * área profesional: se lleva al login con el destino en `next` para volver tras entrar (p. ej.
 * desde el enlace de un email al equipo). Una sola vez aunque fallen varias peticiones a la vez.
 * La promesa queda pendiente para que ninguna pantalla pinte un error genérico («No hemos
 * podido…», «Unauthorized») mientras se navega; si la navegación no llega a ocurrir, se libera la
 * redirección y falla con SESSION_EXPIRED.
 */
function redirectToLoginAndWait<T>(): Promise<T> {
  if (!redirectingToLogin) {
    redirectingToLogin = true;
    window.location.assign(loginHref(currentPath()));
  }
  return new Promise<T>((_, reject) => {
    if (typeof window.setTimeout !== 'function') return;
    window.setTimeout(() => {
      redirectingToLogin = false;
      reject(sessionExpiredError());
    }, LOGIN_REDIRECT_TIMEOUT_MS);
  });
}

/**
 * 401 de «no hay sesión» en una ESCRITURA (guardar notas, aceptar una solicitud…): no se navega,
 * para no perder lo escrito. Se avisa a la barra lateral (enlace «Iniciar sesión» en otra
 * pestaña) y se lanza SESSION_EXPIRED con un mensaje claro para la pantalla.
 */
function sessionExpiredOnWrite(): ApiError {
  if (typeof window.dispatchEvent === 'function' && typeof Event === 'function') {
    window.dispatchEvent(new Event(SESSION_EXPIRED_EVENT));
  }
  return sessionExpiredError();
}

/** Solo para tests: vuelve a permitir la redirección. */
export function resetSessionRedirectForTests() {
  redirectingToLogin = false;
  redirectingToTerms = false;
}

// Rutas en las que un 401 es una respuesta de negocio (credenciales, código, pendingToken) y
// no un access token caducado. Repetirlas tras renovar la sesión contaría el fallo dos veces
// en el límite de intentos del MFA.
const NO_REFRESH_PATHS = new Set(['/auth/login', '/auth/login/mfa', '/auth/refresh']);
// En estas rutas, el 401 puede venir del guard (token caducado) o del servicio (contraseña o
// código incorrectos). Solo se renueva y repite si el 401 es el genérico del guard.
export const BUSINESS_401_PATHS: ReadonlySet<string> = new Set(['/auth/mfa/confirm', '/auth/mfa/disable', '/auth/change-password']);
const AUTH_LAYER_401_MESSAGES = new Set(['Unauthorized', 'Token no válido para este dominio']);
// 401 de negocio identificados por su código (rutas con parámetros, que no caben en BUSINESS_401_PATHS):
// contraseña de reautenticación incorrecta. Nunca se renueva ni se repite (contaría el fallo dos veces).
export const BUSINESS_401_CODES: ReadonlySet<string> = new Set(['PLATFORM_REAUTH_FAILED']);

/** Peticiones de la propia identificación: no se comprueba de quién es la sesión. */
const NO_OWNER_CHECK_PATHS = new Set([...NO_REFRESH_PATHS, '/auth/me', '/auth/logout']);

/** Si la sesión ya es de otra persona, la petición no sale (ni se repite): la página se está recargando. */
async function stopIfAnotherOwner(path: string): Promise<void> {
  if (NO_OWNER_CHECK_PATHS.has(path) || (await sameOwner())) return;
  await new Promise<never>(() => undefined);
}

async function readError(response: Response): Promise<{ message?: string; code?: string }> {
  const body = (await response.json().catch(() => ({}))) as { message?: unknown; code?: unknown };
  const code = typeof body.code === 'string' ? body.code : undefined;
  if (Array.isArray(body.message)) return { message: body.message.join('. '), code };
  return { message: typeof body.message === 'string' ? body.message : undefined, code };
}

async function readMessage(response: Response): Promise<string | undefined> {
  return (await readError(response)).message;
}

async function shouldRefresh(path: string, response: Response): Promise<boolean> {
  if (NO_REFRESH_PATHS.has(path)) return false;
  // Sin la cookie CSRF buena la API no ha hecho nada: al renovar llega otra y se puede repetir.
  if (await isCsrfRejection(response)) return true;
  if (response.status !== 401) return false;
  const { code } = await readError(response.clone());
  if (code && BUSINESS_401_CODES.has(code)) return false;
  if (!BUSINESS_401_PATHS.has(path)) return true;
  const message = await readMessage(response.clone());
  return message === undefined || AUTH_LAYER_401_MESSAGES.has(message);
}

/**
 * Cliente de la API. Si una petición autenticada devuelve 401 (access token caducado),
 * intenta renovar la sesión una vez vía /auth/refresh y repite la petición original antes
 * de rendirse. Esto evita que el usuario tenga que volver a iniciar sesión cada 15 minutos.
 * Lo mismo con el 403 de la cookie CSRF; si después sigue faltando, se trata como sesión caducada.
 * Si tras ese único intento la respuesta sigue siendo 401 SESSION_REVOKED (baja del equipo o
 * contraseña cambiada), se lleva al login con un aviso.
 * Los errores se lanzan como ApiError (con `status`).
 */
export type ApiOptions = {
  /**
   * Petición de fondo (contadores que se refrescan solos cada minuto). Sin sesión NO navega al
   * login aunque sea una lectura: la persona puede estar escribiendo (notas de sesión…) y no debe
   * perderlo. Se comporta como una escritura: aviso en la barra lateral y SESSION_EXPIRED.
   */
  background?: boolean;
};

/**
 * Una sola renovación a la vez, también entre pestañas. Cada una gasta el refresh token: si dos renuevan a la
 * vez, la API ve el mismo token dos veces, lo da por robado y cierra la sesión entera.
 */
let renewing: Promise<Response> | null = null;

function renew(): Promise<Response> {
  if (renewing) return renewing;
  const before = readCookie('csrf_token');
  renewing = oneTabAtATime('asepsico:renovar-sesion', async () => {
    // Cada renovación cambia `csrf_token`: si mientras se esperaba el turno ha cambiado, ya lo ha hecho otra pestaña.
    const now = readCookie('csrf_token');
    return now && now !== before ? new Response(null, { status: 204 }) : request('/auth/refresh', { method: 'POST' });
  }).finally(() => { renewing = null; });
  return renewing;
}

export async function api<T>(path: string, init: RequestInit = {}, options: ApiOptions = {}): Promise<T> {
  await stopIfAnotherOwner(path);
  let response = await request<T>(path, init);
  let refreshFailed = false;
  if (await shouldRefresh(path, response)) {
    const refreshed = await renew();
    if (refreshed.ok) {
      await stopIfAnotherOwner(path); // la renovación usa la cookie del navegador: puede ser la de otra persona
      response = await request<T>(path, init);
    } else {
      refreshFailed = true;
    }
  }
  // Sin sesión solo si la RENOVACIÓN ha fallado. Si renovó bien y el reintento sigue en 401, es un
  // 401 de negocio (contraseña incorrecta al exportar, SESSION_REQUIRED…) y se lanza tal cual.
  const csrfRejected = await isCsrfRejection(response);
  const sessionLost = csrfRejected || (refreshFailed && response.status === 401);
  if (!response.ok) {
    const body = (await response.clone().json().catch(() => ({}))) as Record<string, unknown>;
    const { message: apiMessage, code } = await readError(response);
    let message = serverErrorMessage(apiMessage, response.status, saves(path, init)) ?? 'Error de conexión';
    // El límite genérico por IP (Throttler) responde en inglés; el del MFA ya trae su texto.
    if (response.status === 429 && message.startsWith('ThrottlerException')) {
      message = 'Demasiadas peticiones seguidas. Espera un minuto y vuelve a intentarlo.';
    }
    redirectToTermsIfRequired(response.status, code);
    if (!NO_REFRESH_PATHS.has(path)) redirectToLoginIfRevoked(response.status, code);
    if (sessionLost && code !== SESSION_REVOKED && handlesLostSession()) {
      if (isReadOnly(init) && !options.background) return redirectToLoginAndWait<T>();
      throw sessionExpiredOnWrite();
    }
    if (csrfRejected) throw sessionExpiredError();
    const error = new ApiError(message, response.status, code);
    error.body = body && typeof body === 'object' ? body : {};
    throw error;
  }
  // 204 sin cuerpo (p. ej. la supresión de un alta del panel de plataforma).
  if (response.status === 204) return undefined as T;
  return orConnectionError(response.json(), saves(path, init) ? MAYBE_SAVED : NO_CONNECTION);
}

/**
 * Renueva la sesión para que el access token refleje cambios de la cuenta (p. ej. el MFA
 * recién activado). Devuelve false si no se pudo; no lanza.
 */
export async function refreshSession(): Promise<boolean> {
  try {
    return (await renew()).ok;
  } catch {
    return false;
  }
}

/**
 * Cierra la sesión en la API. Con el acceso caducado (15 min) contesta 401 sin cerrar nada y la sesión se
 * podía seguir renovando desde ese navegador: se renueva y se repite, una vez. Lo mismo con el 403, cuando falta
 * `csrf_token` o ya no es el bueno: al renovar llega uno nuevo. Lanza si no ha quedado cerrada.
 */
export async function logout() {
  let response = await request('/auth/logout', { method: 'POST' });
  if (response.status === 401 || response.status === 403) {
    if ((await renew()).status === 401) return; // no queda sesión que cerrar
    response = await request('/auth/logout', { method: 'POST' });
  }
  if (!response.ok) throw new ApiError('No se ha podido cerrar la sesión.', response.status);
}
