'use client';
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';

/** El diálogo modal que se ve encima de todo, si hay alguno. Los que se abren desde otro van dentro de él, así que es el último. */
export function openModal(root: Pick<Document, 'querySelectorAll'>): Element | null {
  return [...root.querySelectorAll('dialog[open]')].filter((dialog) => dialog.matches(':modal')).pop() ?? null;
}

/**
 * «Tu sesión ha caducado», con el enlace para entrar en otra pestaña. Con un diálogo modal abierto lo de fuera ni
 * se ve entero ni se puede pulsar: mientras lo haya, el aviso se pinta dentro. Así no hay que cerrarlo y perder lo escrito.
 */
export default function SessionExpiredBanner({ loginLink, onClose }: { loginLink: string; onClose: () => void }) {
  const [modal, setModal] = useState<Element | null>(null);
  useEffect(() => {
    if (typeof MutationObserver === 'undefined') return;
    const look = () => setModal(openModal(document));
    look();
    const observer = new MutationObserver(look);
    observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['open'] });
    return () => observer.disconnect();
  }, []);

  const banner = (
    <div className="session-expired-banner" role="alert">
      <p>
        <strong>Tu sesión ha caducado.</strong> Lo que has escrito sigue en esta pantalla: inicia sesión en otra pestaña y vuelve aquí para guardar.
      </p>
      <div className="session-expired-actions">
        <a className="primary-action" href={loginLink} target="_blank" rel="noopener noreferrer">Iniciar sesión<span className="sr-only"> (se abre en otra pestaña)</span></a>
        <button type="button" className="search-action" onClick={onClose}>Ya he entrado</button>
      </div>
    </div>
  );
  return modal ? createPortal(banner, modal) : banner;
}
