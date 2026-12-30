import { orConnectionError } from './connection';
import { isPublicPath } from './login-redirect';

/*
 * De quién es lo que hay en pantalla.
 *
 * Las cookies de sesión son de todo el navegador: si caduca la sesión de una persona y otra entra en
 * otra pestaña, la primera pestaña conservaba los datos de la primera y guardaba con la sesión de la
 * segunda. Aquí se recuerda (solo en memoria) quién cargó la página; si ya no es quien tiene la
 * sesión, la página se oculta y se recarga. Lo que se hubiera escrito se pierde a propósito: no
 * puede quedar a nombre de otra persona.
 *
 * El id de usuario no está en ninguna cookie legible. Se pregunta a GET /auth/me solo si ha cambiado
 * la cookie CSRF, que la API renueva en cada inicio de sesión y en cada renovación (unos 15 minutos).
 */

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000/api/v1';

/** El equipo y el portal del paciente tienen sesiones distintas en el mismo navegador. */
type Area = 'staff' | 'portal';

/**
 * El portal tiene su cookie, `portal_csrf_token`: así cerrar una sesión no deja a la otra sin poder guardar.
 */
export function csrfCookie(from: Area = 'staff'): string | null {
  if (typeof document === 'undefined') return null;
  const name = from === 'portal' ? 'portal_csrf_token' : 'csrf_token';
  return document.cookie?.match(new RegExp(`(?:^|; )${name}=([^;]+)`))?.[1] ?? null;
}

let area: Area = 'staff';
let owner: string | null = null;
/** Valor de la cookie CSRF con el que se comprobó por última vez que la sesión es de `owner`. */
let checkedCsrf: string | null = null;
let checking: Promise<boolean> | null = null;
let leaving = false;

/** Oculta la página en el acto (sin esperar a React) para que no se vea nada mientras se va. */
export function hidePage() {
  if (typeof document !== 'undefined' && document.documentElement) document.documentElement.style.visibility = 'hidden';
}

/** Oculta y vuelve a pedir la página: la API decide qué puede ver quien tiene ahora la sesión. */
export function reloadHidden() {
  if (leaving) return;
  leaving = true;
  hidePage();
  // Sin el «¿Salir sin guardar?» de algunas pantallas: cancelarlo dejaría los datos de otra persona.
  window.addEventListener('beforeunload', (event) => event.stopImmediatePropagation(), { capture: true });
  window.location.reload();
}

/** GET /auth/me (o el panel del portal) ha contestado. `csrf` es la cookie que había al pedirlo. `false` si es de otra persona o la página ya se está recargando: no hay que pedir nada más. */
export function noteOwner(userId: string | null, csrf: string | null, from: Area = 'staff'): boolean {
  if (leaving) return false;
  if (!userId) return true;
  if (owner && area === from && owner !== userId) { reloadHidden(); return false; }
  owner = userId; area = from;
  if (csrf && csrf === csrfCookie(from)) checkedCsrf = csrf;
  return true;
}

/** De quién es el portal: el paciente y su tutor entran con cuentas distintas y no ven lo mismo. */
export function portalOwner(dashboard: { patient?: { id?: string } | null; accessorType?: string } | null): string | null {
  return dashboard?.patient?.id ? `${dashboard.patient.id}/${dashboard.accessorType ?? ''}` : null;
}

/** Se ha cerrado la sesión sin salir de la página (portal): lo siguiente que cargue puede ser de otra persona. */
export function forgetOwner() { owner = null; checkedCsrf = null; }

/**
 * `false` si la sesión ya es de otra persona (la página se está recargando). Sin sesión, `true`: no
 * hay nadie distinto y lo escrito debe seguir en pantalla. Lanza si no se ha podido comprobar.
 */
export function sameOwner(): Promise<boolean> {
  if (leaving) return Promise.resolve(false);
  const csrf = csrfCookie(area);
  if (!owner || !csrf || csrf === checkedCsrf) return Promise.resolve(true);
  checking ??= (async () => {
    const response = await orConnectionError(fetch(`${API_URL}${area === 'portal' ? '/portal/dashboard' : '/auth/me'}`, { credentials: 'include', cache: 'no-store' }));
    if (response.status === 401) return true;
    // 403 (falta la verificación en dos pasos) y 428 (condiciones sin aceptar): la API no dice de quién es la
    // sesión. Se recarga y ella lleva a cada cual a su pantalla.
    if (response.ok || response.status === 403 || response.status === 428) {
      const body = response.ok ? await orConnectionError(response.json()) : null;
      const current = area === 'portal' ? portalOwner(body) : ((body as { userId?: string } | null)?.userId ?? null);
      if (current === owner) { checkedCsrf = csrf; return true; }
      reloadHidden();
      return false;
    }
    throw new Error('No hemos podido comprobar tu sesión. Vuelve a intentarlo.');
  })().finally(() => { checking = null; });
  return checking;
}

/*
 * «Cerrar sesión» en una pestaña cierra también lo que hay a la vista en las demás. Solo si se pulsa: una
 * sesión que caduca no avisa a nadie y lo escrito sigue en pantalla.
 */
let channel: BroadcastChannel | null = null;

/** Escucha los cierres de las otras pestañas. Se usa el mismo canal para avisar: así no se oye a sí misma. */
export function listenLogouts() {
  if (channel || typeof BroadcastChannel === 'undefined') return;
  channel = new BroadcastChannel('asepsico:logout');
  channel.onmessage = (event) => { if (owner && event.data === area) reloadHidden(); };
}

/** Se ha pulsado «Cerrar sesión» y la API ya la ha cerrado. */
export function announceLogout(from: Area = 'staff') {
  listenLogouts();
  channel?.postMessage(from);
}

/** El navegador devuelve la página tal y como quedó (botón «Atrás»): puede ser de una sesión ya cerrada. */
export function onPageShow(event: { persisted: boolean }) {
  if (!event.persisted) return;
  const path = window.location.pathname;
  // Las públicas (inicio de sesión, alta, textos legales) no enseñan datos de nadie; el portal, sí.
  if (isPublicPath(path) && path.replace(/\/$/, '') !== '/portal') return;
  leaving = false;
  reloadHidden();
}

/** Se vuelve a esta pestaña: ¿ha entrado otra persona mientras tanto? */
export function onVisible() {
  if (document.visibilityState === 'visible') sameOwner().catch(() => undefined);
}

/** Solo para tests. */
export function resetSessionOwnerForTests() { area = 'staff'; channel?.close(); channel = null; owner = null; checkedCsrf = null; checking = null; leaving = false; }
