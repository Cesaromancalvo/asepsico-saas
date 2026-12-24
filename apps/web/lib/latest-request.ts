import { useCallback, useRef } from 'react';

/**
 * Las respuestas pueden llegar en otro orden que las peticiones. Cada llamada a la función devuelta abre
 * un turno y da `isLatest()`: true mientras no se haya abierto otro. Tras cada `await`, si no lo es, la
 * respuesta (o el error) se descarta.
 *
 *   const isLatest = begin();
 *   const rows = await api(…);
 *   if (!isLatest()) return;
 */
export function useLatestRequest(): () => () => boolean {
  const turn = useRef(0);
  return useCallback(() => {
    const mine = ++turn.current;
    return () => turn.current === mine;
  }, []);
}
