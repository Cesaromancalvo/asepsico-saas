'use client';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import Icon from './Icon';

/** «Mi cuenta»: en el móvil va aquí y no se repite en «Más». */
export const ACCOUNT_PATH = '/settings/security';

type Props = { name: string; role: string; initials: string; pathname: string; accountActive?: boolean; termsPending: boolean; onLogout: () => void };

/**
 * Tu cuenta en el móvil (700 px o menos): lo que en escritorio está al pie de la barra lateral, que ahí no
 * se ve. El botón va en la barra superior, junto a la campana, y despliega quién eres, «Mi cuenta» y «Cerrar sesión».
 */
export default function MobileAccount({ name, role, initials, pathname, accountActive, termsPending, onLogout }: Props) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLButtonElement>(null);

  useEffect(() => { setOpen(false); }, [pathname]);
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') { setOpen(false); opener.current?.focus(); } };
    // `mousedown` y `focusin`: tocar fuera o seguir con el teclado cierra el desplegable.
    const onOutside = (event: Event) => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
    document.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onOutside);
    document.addEventListener('focusin', onOutside);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', onOutside);
      document.removeEventListener('focusin', onOutside);
    };
  }, [open]);

  return (
    <div className="mobile-account" ref={root}>
      <button
        ref={opener}
        type="button"
        className="mobile-account-button"
        aria-label={`Tu cuenta: ${name}${termsPending ? '. Tienes condiciones nuevas pendientes de aceptar' : ''}`}
        aria-expanded={open}
        aria-controls={open ? 'mobile-account-panel' : undefined}
        onClick={() => setOpen((now) => !now)}
      >
        <span className="profile-avatar" aria-hidden="true">{initials}</span>
        {termsPending && <span className="mobile-account-dot" aria-hidden="true" />}
      </button>
      {open && (
        <div className="mobile-account-panel" id="mobile-account-panel" role="group" aria-label="Tu cuenta">
          <p className="mobile-account-who"><strong>{name}</strong><small>{role}</small></p>
          {termsPending && (
            <p className="sidebar-terms-notice" role="note">
              Tienes condiciones nuevas pendientes de aceptar. <Link href="/terms">Revisar y aceptar</Link>
            </p>
          )}
          <Link href={ACCOUNT_PATH} className="mobile-account-link" aria-current={accountActive ? 'page' : undefined} onClick={() => setOpen(false)}><Icon name="shield" size={20} />Mi cuenta</Link>
          <button type="button" className="mobile-account-logout" onClick={onLogout}><Icon name="logout" size={20} />Cerrar sesión</button>
        </div>
      )}
    </div>
  );
}
