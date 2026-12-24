/*
 * Una sola pestaña a la vez. Con `navigator.locks` lo garantiza el navegador. Donde no existe (Safari anterior
 * a 15.4) se hace un turno en localStorage: solo guarda un número al azar y una hora, nada de la sesión. No es
 * infalible, pero deja el choque en milisegundos. Sin localStorage, se sigue sin turno, como hasta ahora.
 */
const LEASE_MS = 15_000;
const SETTLE_MS = 50;
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function withLease<T>(name: string, run: () => Promise<T>): Promise<T> {
  const mine = Math.random().toString(36).slice(2);
  try {
    for (;;) {
      const [, until] = (localStorage.getItem(name) ?? '').split(':');
      // Una pestaña cerrada a medias no deja el turno cogido para siempre (ni un reloj atrasado).
      const left = Number(until) - Date.now();
      if (!(left > 0 && left <= LEASE_MS)) {
        localStorage.setItem(name, `${mine}:${Date.now() + LEASE_MS}`);
        await wait(SETTLE_MS); // si otra ha escrito a la vez, se queda la última
        if (localStorage.getItem(name)?.startsWith(`${mine}:`)) break;
      }
      await wait(SETTLE_MS);
    }
  } catch { return run(); }
  try { return await run(); } finally {
    try { if (localStorage.getItem(name)?.startsWith(`${mine}:`)) localStorage.removeItem(name); } catch { /* caduca solo */ }
  }
}

export function oneTabAtATime<T>(name: string, run: () => Promise<T>): Promise<T> {
  const locks = typeof navigator === 'undefined' ? undefined : navigator.locks;
  if (locks) return locks.request(name, run) as Promise<T>;
  return withLease(name, run); // si el navegador bloquea localStorage, leerlo lanza y se sigue sin turno
}
