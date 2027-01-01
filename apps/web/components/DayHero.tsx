'use client';

import Link from 'next/link';
import { useState, type ReactNode } from 'react';
import Icon from './Icon';
import type { Viewer } from '../lib/clinical';
import { countsAsSession, daySummary, DaySession, formatTime, fullName, initialsOf, pickNextSession, sessionDetail, startsIn } from '../lib/day-view';
import { patientHref, prepareSessionHref, sessionHref } from '../lib/routes';
import { canPrepareFromDay } from '../lib/session-preparation';

/*
 * «Sesiones de hoy»: la próxima cita con «Preparar sesión» a un toque y, debajo, las demás. En el móvil
 * las demás van plegadas, salvo las que esperan respuesta a «¿Se hizo esta sesión?».
 */

const CLOSED_LABEL: Record<string, string> = { COMPLETED: 'Hecha', CANCELLED: 'Cancelada', NO_SHOW: 'No vino' };

type Props = {
  sessions: DaySession[];
  viewer: Viewer;
  now: Date;
  /** Mensaje tras cerrar una sesión. */
  message: string;
  /** La pregunta «¿Se hizo esta sesión?» de una cita, o false si no toca preguntarla. */
  outcome: (session: DaySession) => ReactNode;
};

export default function DayHero({ sessions, viewer, now, message, outcome }: Props) {
  const [open, setOpen] = useState(false);
  const next = pickNextSession(sessions, viewer, now);
  const others = sessions.filter((session) => session.id !== next?.id).map((session) => ({ session, question: outcome(session) }));
  const asking = others.filter((item) => item.question);
  const rest = others.filter((item) => !item.question);
  const restLabel = rest.length === 1 ? 'la otra' : `las otras ${rest.length}`;

  function row({ session, question }: (typeof others)[number]) {
    const name = fullName(session.patient);
    const time = formatTime(session.startsAt);
    const prepare = canPrepareFromDay(session, viewer) && new Date(session.endsAt).getTime() > now.getTime();
    return (
      <li key={session.id}>
        <time dateTime={session.startsAt}>{time}</time>
        <span className="day-avatar" aria-hidden="true">{initialsOf(name)}</span>
        <span className="day-who"><Link href={patientHref(session.patient.id)} className="day-name">{name}</Link><small>{sessionDetail(session)}</small></span>
        {CLOSED_LABEL[session.status] && (
          <span className={`day-state${session.status === 'COMPLETED' ? ' is-done' : ''}`}>
            {session.status === 'COMPLETED' && <Icon name="check" size={14} />}{CLOSED_LABEL[session.status]}
          </span>
        )}
        {prepare
          ? <Link href={prepareSessionHref(session.id)} className="day-open" aria-label={`Preparar la sesión de ${name}, ${time}`}>Preparar</Link>
          : <Link href={sessionHref(session.id)} className="day-open" aria-label={`Ver cita de ${name}, ${time}`}>Ver cita</Link>}
        {question}
      </li>
    );
  }

  return (
    <section className="day-card day-hero" aria-labelledby="day-hero-title">
      <div className="day-hero-head">
        <div>
          <h2 id="day-hero-title">Sesiones de hoy</h2>
          <small>{daySummary(sessions, now) || 'Ninguna por ahora'}</small>
        </div>
        <span className="day-hero-total" aria-hidden="true">{sessions.filter(countsAsSession).length}</span>
      </div>

      {next ? (
        <div className="day-next">
          <p className="day-next-label"><Icon name="clock" size={16} />Próxima, {startsIn(next.startsAt, now)}</p>
          <div className="day-next-row">
            <time dateTime={next.startsAt}>{formatTime(next.startsAt)}</time>
            <span className="day-avatar" aria-hidden="true">{initialsOf(fullName(next.patient))}</span>
            <span className="day-who"><Link href={patientHref(next.patient.id)} className="day-name">{fullName(next.patient)}</Link><small>{sessionDetail(next)}</small></span>
          </div>
          {canPrepareFromDay(next, viewer)
            ? <Link href={prepareSessionHref(next.id)} className="primary-action">Preparar sesión<Icon name="arrowRight" size={18} /></Link>
            : <Link href={sessionHref(next.id)} className="primary-action">Ver cita<Icon name="arrowRight" size={18} /></Link>}
        </div>
      ) : (
        <div className="day-next">
          <p className="day-next-label"><Icon name="sun" size={16} />{sessions.length ? 'No te quedan citas hoy' : 'Tu jornada está despejada'}</p>
          <p className="day-next-empty">Programa una cita o aprovecha para revisar seguimientos pendientes.</p>
          <Link href="/agenda?new=true" className="primary-action"><Icon name="plus" size={18} />Programar cita</Link>
        </div>
      )}

      {message && <p className="day-hero-message" role="status">{message}</p>}
      {asking.length > 0 && <ul className="day-list" aria-label="Sesiones por cerrar">{asking.map(row)}</ul>}
      {rest.length > 0 && (
        <>
          <button type="button" className="day-more" aria-expanded={open} aria-controls="day-rest" onClick={() => setOpen((value) => !value)}>
            <span>{open ? 'Ocultar' : 'Ver'} {restLabel}</span><Icon name="chevronRight" size={18} />
          </button>
          <ul id="day-rest" className={`day-list day-rest${open ? ' is-open' : ''}`}>{rest.map(row)}</ul>
        </>
      )}
      <p className="day-agenda"><Link href="/agenda">Ver agenda completa<Icon name="arrowRight" size={16} /></Link></p>
    </section>
  );
}
