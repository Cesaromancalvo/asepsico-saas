'use client';
import Link from 'next/link';
import { KeyboardEvent, ReactNode, useEffect, useId, useRef, useState } from 'react';
import Icon, { IconName } from './Icon';

/*
 * Menú «⋯» de una cita de la agenda semanal (spec fase 2, A5 y C1–C2).
 * Botón con aria-haspopup="menu" y aria-expanded. Con el teclado: Intro, Espacio o flecha abajo
 * abren el menú con el foco en la primera opción; las flechas, Inicio y Fin lo recorren; Esc lo
 * cierra y devuelve el foco al botón; Tab lo cierra. Un clic fuera también lo cierra.
 * Solo muestra datos administrativos (tipo, profesional, ubicación): nunca contenido clínico.
 */

export type SessionMenuItem =
  | { key: string; label: string; icon: IconName; href: string; external?: boolean; danger?: boolean }
  | { key: string; label: string; icon: IconName; onSelect: () => void; danger?: boolean; separatorBefore?: boolean };

type Props = {
  /** «Acciones de la sesión de <paciente>, <hora>». */
  label: string;
  /** Cabecera del menú: título y pares dato/valor (solo administrativos). */
  title: string;
  details: { term: string; value: ReactNode }[];
  items: SessionMenuItem[];
};

export default function SessionMenu({ label, title, details, items }: Props) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const itemRefs = useRef<(HTMLElement | null)[]>([]);
  const menuId = useId();
  // Opción que recibe el foco al abrir (0 = primera, -1 = última).
  const pendingFocus = useRef<number | null>(null);

  useEffect(() => {
    if (!open) return;
    if (pendingFocus.current !== null) {
      const list = itemRefs.current.filter(Boolean) as HTMLElement[];
      const target = pendingFocus.current < 0 ? list[list.length - 1] : list[pendingFocus.current];
      target?.focus();
      pendingFocus.current = null;
    }
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [open]);

  function openMenu(focusIndex: number) {
    pendingFocus.current = focusIndex;
    setOpen(true);
  }

  function close(returnFocus: boolean) {
    setOpen(false);
    if (returnFocus) buttonRef.current?.focus();
  }

  function onButtonKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    if (event.key === 'ArrowDown' || event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      if (open) close(false);
      else openMenu(0);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      openMenu(-1);
    } else if (event.key === 'Escape' && open) {
      event.preventDefault();
      close(true);
    }
  }

  function onMenuKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const list = itemRefs.current.filter(Boolean) as HTMLElement[];
    const index = list.indexOf(document.activeElement as HTMLElement);
    const move = (next: number) => {
      event.preventDefault();
      list[(next + list.length) % list.length]?.focus();
    };
    switch (event.key) {
      case 'ArrowDown': move(index + 1); break;
      case 'ArrowUp': move(index - 1); break;
      case 'Home': move(0); break;
      case 'End': move(list.length - 1); break;
      case 'Escape': event.preventDefault(); close(true); break;
      case 'Tab': setOpen(false); break;
      default: break;
    }
  }

  itemRefs.current = [];

  return (
    <div className="session-menu" ref={rootRef}>
      <button
        ref={buttonRef}
        type="button"
        className="appt-tool"
        aria-label={label}
        title="Más acciones"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => (open ? close(false) : openMenu(0))}
        onKeyDown={onButtonKeyDown}
      >
        <Icon name="more" size={18} />
      </button>
      {open && (
        <div className="session-menu-panel" onKeyDown={onMenuKeyDown}>
          <div className="session-menu-info">
            <strong>{title}</strong>
            {details.length > 0 && (
              <dl>
                {details.map((detail) => (
                  <div key={detail.term}>
                    <dt>{detail.term}</dt>
                    <dd>{detail.value}</dd>
                  </div>
                ))}
              </dl>
            )}
          </div>
          <div id={menuId} role="menu" aria-label={label}>
          {items.map((item, index) => {
            const className = `session-menu-item${item.danger ? ' is-danger' : ''}`;
            const content = <><Icon name={item.icon} size={16} /><span>{item.label}</span></>;
            const ref = (node: HTMLElement | null) => { itemRefs.current[index] = node; };
            if ('href' in item) {
              return item.external ? (
                <a key={item.key} ref={ref} role="menuitem" tabIndex={-1} className={className} href={item.href} target="_blank" rel="noopener noreferrer" onClick={() => setOpen(false)}>
                  {content}<span className="sr-only"> (se abre en otra pestaña)</span>
                </a>
              ) : (
                <Link key={item.key} ref={ref} role="menuitem" tabIndex={-1} className={className} href={item.href} onClick={() => setOpen(false)}>
                  {content}
                </Link>
              );
            }
            return (
              <div key={item.key} role="none">
                {item.separatorBefore && <hr className="session-menu-separator" role="separator" />}
                <button
                  ref={ref}
                  type="button"
                  role="menuitem"
                  tabIndex={-1}
                  className={className}
                  onClick={() => { close(true); item.onSelect(); }}
                >
                  {content}
                </button>
              </div>
            );
          })}
          </div>
        </div>
      )}
    </div>
  );
}
