'use client';

import { ReactNode, useRef, useState } from 'react';
import { PORTAL_FIRST_APPOINTMENTS } from '@/lib/booking';
import { EmptyState } from './Icon';

/*
 * Portal del paciente: listas de citas. Con citas que se repiten puede haber decenas, así que se ven
 * las primeras y un botón que dice cuántas hay en total. Nunca se oculta que hay más.
 */

/** «Ver las 26 citas» / «Ver solo las 5 primeras». Con pocas citas no sale. */
export function ShowAllAppointments({ total, expanded, onToggle }: { total: number; expanded: boolean; onToggle: () => void }) {
  if (total <= PORTAL_FIRST_APPOINTMENTS) return null;
  return (
    <button type="button" className="button secondary cp-show-all" aria-expanded={expanded} onClick={onToggle}>
      {expanded ? `Ver solo las ${PORTAL_FIRST_APPOINTMENTS} primeras` : `Ver las ${total} citas`}
    </button>
  );
}

/** Al desplegar, el foco va a la primera cita que antes no se veía (el botón queda al final). */
export function useShowAll<T extends HTMLElement>() {
  const [expanded, setExpanded] = useState(false);
  const firstExtra = useRef<T>(null);
  const toggle = () => {
    setExpanded(!expanded);
    if (!expanded) requestAnimationFrame(() => firstExtra.current?.focus());
  };
  const extraProps = (index: number) => (index === PORTAL_FIRST_APPOINTMENTS ? { ref: firstExtra, tabIndex: -1 } : {});
  return { expanded, toggle, extraProps, visible: <R,>(rows: R[]) => (expanded ? rows : rows.slice(0, PORTAL_FIRST_APPOINTMENTS)) };
}

export const UPCOMING_APPOINTMENTS_ID = 'proximas-citas';
/** Los avisos de varias citas remiten a «Próximas citas»: llevan un enlace a esa tarjeta. */
export const mentionsUpcoming = (body: string) => body.includes('«Próximas citas»');

type UpcomingAppointment = { id: string; startsAt: string; type: string; location?: string | null; videoCallUrl?: string | null };

export default function UpcomingAppointments({ sessions, title, typeLabel }: { sessions: UpcomingAppointment[]; title: ReactNode; typeLabel: (type: string) => string }) {
  const { expanded, toggle, extraProps, visible } = useShowAll<HTMLDivElement>();
  return (
    <article className="portal-card" id={UPCOMING_APPOINTMENTS_ID}>
      {title}
      {visible(sessions).map((s, index) => (
        <div className="portal-item" key={s.id} {...extraProps(index)}>
          <strong>{new Date(s.startsAt).toLocaleString('es-ES', { dateStyle: 'medium', timeStyle: 'short' })}</strong>
          <span>{typeLabel(s.type)} · {s.location || 'Ubicación pendiente'}</span>
          {s.videoCallUrl && <a href={s.videoCallUrl} target="_blank" rel="noreferrer">Acceder a videollamada</a>}
        </div>
      ))}
      <ShowAllAppointments total={sessions.length} expanded={expanded} onToggle={toggle} />
      {!sessions.length && <EmptyState icon="calendar" title="Sin citas próximas" compact>Cuando tu profesional programe una cita, aparecerá aquí.</EmptyState>}
    </article>
  );
}
