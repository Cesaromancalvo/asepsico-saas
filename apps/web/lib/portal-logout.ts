import { csrfCookie } from './session-owner';

const API = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000/api/v1';

/**
 * Cierra la sesión del portal de este navegador. Lanza si no ha quedado cerrada. Un rechazo con la sesión
 * ya caducada, o sin ninguna abierta, no es un fallo: no queda nada que cerrar.
 */
export async function logoutPortal() {
  const r = await fetch(`${API}/portal/auth/logout`, { method: 'POST', credentials: 'include', headers: { 'x-csrf-token': decodeURIComponent(csrfCookie('portal') ?? '') } });
  if (r.ok) return;
  const check = await fetch(`${API}/portal/dashboard`, { credentials: 'include', cache: 'no-store' });
  if (check.status !== 401) throw new Error('No se ha podido cerrar la sesión.');
}
