/*
 * Sin respuesta de AsePsico. `fetch` lanza un TypeError con el texto del navegador («Failed to fetch» en Chrome,
 * «Load failed» en Safari) y casi todas las pantallas enseñan `error.message`: aquí se cambia por uno que se entienda.
 */

export const NO_CONNECTION = 'No hay conexión con AsePsico. Comprueba tu conexión y vuelve a intentarlo.';
/** Se estaba guardando: la petición pudo llegar aunque la respuesta no. No se afirma ni que sí ni que no. */
export const MAYBE_SAVED = 'Se ha perdido la conexión con AsePsico. Comprueba si el cambio se ha guardado antes de repetirlo.';

/** Sigue siendo un TypeError, como el de `fetch`: hay pantallas que distinguen por eso «sin conexión» de «ha fallado». */
export class ConnectionError extends TypeError {
  constructor(message = NO_CONNECTION) {
    super(message);
    this.name = 'ConnectionError';
  }
}

/** Espera la respuesta (o su cuerpo, que también puede cortarse) y, si no llega, lanza un ConnectionError. */
export async function orConnectionError<T>(pending: Promise<T>, message?: string): Promise<T> {
  try {
    return await pending;
  } catch {
    throw new ConnectionError(message);
  }
}

/**
 * Textos genéricos del servidor, que llegan en inglés: los fallos internos («Internal server error») y el límite
 * de peticiones por IP («ThrottlerException…»). Los mensajes propios de la API se dejan tal cual.
 */
export function readableMessage(message: string | undefined, status: number, writing: boolean): string | undefined {
  if (status === 429) return !message || message.startsWith('ThrottlerException') ? 'Demasiadas peticiones seguidas. Espera un minuto y vuelve a intentarlo.' : message;
  if (status < 500 || (message && !/^(internal server error|bad gateway|service unavailable|gateway timeout)$/i.test(message))) return message;
  return `Ha habido un problema en AsePsico. ${writing ? 'Comprueba si el cambio se ha guardado antes de repetirlo.' : 'Vuelve a intentarlo en un momento.'}`;
}
