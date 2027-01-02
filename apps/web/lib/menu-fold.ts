import { useEffect, useState } from 'react';

/*
 * «Plegar menú» en el ordenador: la barra lateral se queda en iconos. Es una preferencia de pantalla
 * (sí o no), sin datos de nadie; se recuerda en este navegador. Sin almacenamiento, dura lo que la visita.
 */
const KEY = 'asepsico.menu-plegado';
const ATTRIBUTE = 'data-menu-plegado';
let current: boolean | null = null;

function read(): boolean {
  try { return window.localStorage?.getItem(KEY) === '1'; } catch { return false; }
}

function apply(folded: boolean) {
  current = folded;
  document.documentElement.toggleAttribute?.(ATTRIBUTE, folded);
}

export function useMenuFold(): [boolean, () => void] {
  const [folded, setFolded] = useState(current === true);
  useEffect(() => {
    const value = current ?? read();
    apply(value);
    setFolded(value);
  }, []);
  function toggle() {
    const value = !folded;
    apply(value);
    setFolded(value);
    try { window.localStorage.setItem(KEY, value ? '1' : '0'); } catch { /* dura lo que la visita */ }
  }
  return [folded, toggle];
}
