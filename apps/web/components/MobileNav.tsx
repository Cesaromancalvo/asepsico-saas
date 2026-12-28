'use client';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import Icon from './Icon';
import { ACCOUNT_PATH } from './MobileAccount';
import type { NavGroup, NavItem } from './Sidebar';

const MOBILE_QUERY = '(max-width: 700px)';
const REQUESTS = '/agenda/solicitudes';
/** Tienen otro sitio en el móvil: los avisos en la campana y «Mi cuenta» en el menú de las iniciales. */
const ELSEWHERE = ['/notifications', ACCOUNT_PATH];
/** Primero el portal, que es lo que puede tener algo pendiente (docs/producto/menu-movil-mas.md). */
const ORDER = ['portal', 'clinica', 'consulta'];
const HINTS: Record<string, string> = { '/management': 'Cobros y pagos', '/settings/data': 'Exportar datos' };

type Props = {
  /** Los apartados de este rol, los mismos que en la barra lateral: aquí no se decide quién ve qué. */
  groups: NavGroup[];
  /** Ya se sabe el rol. Hasta entonces el cuarto sitio queda libre, para que no cambie a la vista. */
  known: boolean;
  isActive: (href: string) => boolean;
  pending: number;
  onOpen: () => void;
};

/** Barra inferior del móvil: cuatro apartados y «Más», que abre los demás. */
export default function MobileNav({ groups, known, isActive, pending, onOpen }: Props) {
  const [open, setOpen] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const opener = useRef<HTMLButtonElement>(null);

  const all = groups.flatMap((group) => group.items);
  const visible = (href: string) => all.find((item) => item.href === href);
  // Recepción no tiene Mensajes: en su sitio van las solicitudes de cita.
  const fourth = known ? visible('/messages') ?? visible(REQUESTS) : undefined;
  const bar = [visible('/'), visible('/agenda'), visible('/patients'), fourth].filter((item): item is NavItem => Boolean(item));
  const taken = new Set([...bar.map((item) => item.href), ...ELSEWHERE]);
  const more = ORDER.map((id) => groups.find((group) => group.id === id))
    .filter((group): group is NavGroup => Boolean(group))
    .map((group) => ({ ...group, items: group.items.filter((item) => !taken.has(item.href)) }))
    .filter((group) => group.items.length > 0);
  const inside = more.flatMap((group) => group.items);
  const morePending = inside.some((item) => item.pendingBadge) ? pending : 0;

  // <dialog> nativo: el foco no sale y Escape cierra. Al cerrar vuelve a «Más», y se pide a mano: Safari no
  // enfoca un botón al pulsarlo, así que el diálogo no sabría a dónde volver.
  useEffect(() => {
    if (!open) return;
    const element = dialog.current;
    if (element && !element.open) element.showModal();
    const media = window.matchMedia?.(MOBILE_QUERY);
    const onWidth = () => { if (!media?.matches) setOpen(false); };
    media?.addEventListener?.('change', onWidth);
    return () => {
      media?.removeEventListener?.('change', onWidth);
      if (element?.open) element.close();
      opener.current?.focus();
    };
  }, [open]);

  const badge = (count: number) => count > 0 && <span className="mobile-nav-badge" aria-hidden="true">{count > 99 ? '99+' : count}</span>;
  const spoken = (label: string, count: number) => (count > 0 ? `${label}, ${count === 1 ? '1 solicitud de cita pendiente' : `${count} solicitudes de cita pendientes`}` : undefined);

  return (
    <>
      <nav className="mobile-nav" aria-label="Principal">
        {bar.map((item) => {
          const count = item.pendingBadge ? pending : 0;
          return (
            <Link key={item.href} href={item.href} className="mobile-nav-item" aria-current={isActive(item.href) ? 'page' : undefined} aria-label={spoken(item.label, count)}>
              <Icon name={item.icon} size={20} />
              <span>{item.label}</span>
              {badge(count)}
            </Link>
          );
        })}
        <button
          ref={opener}
          type="button"
          className={`mobile-nav-item mobile-nav-more${inside.some((item) => isActive(item.href)) ? ' is-current' : ''}`}
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-label={spoken('Más', morePending)}
          onClick={() => { onOpen(); setOpen(true); }}
        >
          <Icon name="more" size={20} />
          <span>Más</span>
          {badge(morePending)}
        </button>
      </nav>
      <dialog
        ref={dialog}
        className="mobile-more"
        aria-labelledby="mobile-more-title"
        onClose={() => setOpen(false)}
        onClick={(event) => { if (event.target === event.currentTarget) setOpen(false); }}
      >
        {open && (
          <div className="mobile-more-sheet">
            <div className="mobile-more-header">
              <h2 id="mobile-more-title">Más</h2>
              <button type="button" className="mobile-more-close" onClick={() => setOpen(false)}>Cerrar</button>
            </div>
            <nav className="mobile-more-body" aria-label="Más apartados">
              {more.map((group) => (
                <div key={group.id} role="group" aria-labelledby={`mobile-more-${group.id}`}>
                  <h3 id={`mobile-more-${group.id}`}>{group.label}</h3>
                  {group.items.map((item) => {
                    const count = item.pendingBadge ? pending : 0;
                    const label = item.href === REQUESTS ? 'Solicitudes de cita' : item.label;
                    return (
                      <Link key={item.href} href={item.href} className="mobile-more-link" aria-current={isActive(item.href) ? 'page' : undefined} aria-label={spoken(label, count)} onClick={() => setOpen(false)}>
                        <Icon name={item.icon} size={20} />
                        <span>{label}{HINTS[item.href] && <small>{HINTS[item.href]}</small>}</span>
                        {badge(count)}
                      </Link>
                    );
                  })}
                </div>
              ))}
            </nav>
          </div>
        )}
      </dialog>
    </>
  );
}
