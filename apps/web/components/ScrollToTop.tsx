'use client';

import { usePathname } from 'next/navigation';
import { useEffect, useLayoutEffect, useRef } from 'react';

const clean = (path: string) => path.replace(/\/+$/, '') || '/';

/**
 * Al entrar en otra pantalla se empieza arriba. Next no siempre lo hace: si la pantalla nueva arranca con un
 * «Cargando…» corto, da por visto el principio y, al llegar los datos, se queda a media página. Con
 * «Atrás» y «Adelante» no se toca: la posición la repone el navegador.
 */
export default function ScrollToTop() {
  const pathname = usePathname();
  const previous = useRef(pathname);
  const poppedTo = useRef<string | null>(null);

  useEffect(() => {
    const onPop = () => { poppedTo.current = clean(window.location.pathname); };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  useIsomorphicLayoutEffect(() => {
    if (previous.current === pathname) return;
    previous.current = pathname;
    const traversal = poppedTo.current === clean(pathname);
    poppedTo.current = null;
    if (!traversal && !window.location.hash) window.scrollTo(0, 0);
  }, [pathname]);

  return null;
}

// En el servidor (exportación estática) useLayoutEffect solo avisaría en consola.
const useIsomorphicLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;
