'use client';

import { useEffect } from 'react';
import { listenLogouts, onPageShow, onVisible } from '@/lib/session-owner';

/** En todas las pantallas: nada de una sesión cerrada, o de otra persona, se queda a la vista. */
export default function SessionGuard() {
  useEffect(() => {
    listenLogouts();
    window.addEventListener('pageshow', onPageShow);
    window.addEventListener('focus', onVisible);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.removeEventListener('pageshow', onPageShow);
      window.removeEventListener('focus', onVisible);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);
  return null;
}
