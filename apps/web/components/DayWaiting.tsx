'use client';

import Link from 'next/link';
import Icon, { EmptyState, IconName } from './Icon';
import { initialsOf, peopleCount, peopleLabel, WaitingKind, WaitingRow } from '../lib/day-view';
import { patientHref } from '../lib/routes';

const KIND_ICON: Record<WaitingKind, IconName> = { message: 'message', review: 'clipboard', request: 'inbox', follow: 'trend' };

type Props = {
  rows: WaitingRow[];
  /** La API ha llegado a su tope: puede haber más gente de la que se ve. */
  more: boolean;
  requestsFailed: boolean;
  onRetry: () => void;
};

/** «Te están esperando»: quién, por qué y un botón que lleva a resolverlo. Sin contenido del mensaje ni de la tarea. */
export default function DayWaiting({ rows, more, requestsFailed, onRetry }: Props) {
  return (
    <section className="day-card day-waiting" aria-labelledby="day-waiting-title">
      <div className="day-waiting-head">
        <h2 id="day-waiting-title">Te están esperando</h2>
        {rows.length > 0 && <span>{peopleLabel(peopleCount(rows), more).replace(/^a/, 'A')}</span>}
      </div>
      {requestsFailed && (
        <p className="day-load-error" role="alert">No hemos podido cargar las solicitudes de cita. <button type="button" onClick={onRetry}>Reintentar</button></p>
      )}
      {rows.length > 0 ? (
        <ul>
          {rows.map((row) => (
            <li key={row.id}>
              <span className="day-avatar" aria-hidden="true">{initialsOf(row.name)}</span>
              <span className="day-who">
                {row.patientId ? <Link href={patientHref(row.patientId)} className="day-name">{row.name}</Link> : <strong className="day-name">{row.name}</strong>}
                <small className={`day-reason is-${row.kind}`}><Icon name={KIND_ICON[row.kind]} size={16} />{row.text}</small>
              </span>
              <Link href={row.href} className="search-action" aria-label={`${row.action}: ${row.name}, ${row.text}`}>{row.action}</Link>
            </li>
          ))}
        </ul>
      ) : !requestsFailed && <EmptyState icon="checkCircle" title="Todo al día" compact>Nadie espera una respuesta tuya.</EmptyState>}
    </section>
  );
}
