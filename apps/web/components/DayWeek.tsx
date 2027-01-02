'use client';

import Link from 'next/link';
import { sessionsLabel, weekCounts, WeekSession, weekView } from '../lib/day-view';

export type WeekState = { state: 'loading' | 'error' } | { state: 'ready'; sessions: WeekSession[]; truncated: boolean };

/** Altura de una sesión, en px; baja si algún día tiene muchas para que la tarjeta no crezca. */
const UNIT = 21;
const MAX_HEIGHT = 126;

/** «Tu semana»: cuántas sesiones hay cada día. Solo cuenta citas; no da nombres. */
export default function DayWeek({ week, userId, now, onRetry }: { week: WeekState; userId: string | null | undefined; now: Date; onRetry: () => void }) {
  const ready = week.state === 'ready' ? weekView(week.sessions, now) : null;
  // La titular recibe también las citas de su equipo: entonces no es «tu» semana.
  const team = week.state === 'ready' && week.sessions.some((session) => session.therapistId !== userId);
  const unit = ready ? Math.min(UNIT, MAX_HEIGHT / Math.max(1, ...ready.days.map((day) => day.total))) : UNIT;
  const bar = (kind: string, count: number) => count > 0 && <i className={`is-${kind}`} style={{ height: `${Math.max(6, count * unit - 3)}px` }} />;

  return (
    <section className="day-card day-week" aria-labelledby="day-week-title">
      <div className="day-week-sum">
        <h2 id="day-week-title">{team ? 'La semana de la consulta' : 'Tu semana'}</h2>
        {week.state === 'loading' && <p role="status">Cargando…</p>}
        {week.state === 'error' && <p className="day-load-error" role="alert">No hemos podido cargar la semana. <button type="button" onClick={onRetry}>Reintentar</button></p>}
        {ready && (
          <>
            <strong>{week.state === 'ready' && week.truncated ? 'Más de ' : ''}{sessionsLabel(ready.total)}</strong>
            <p>{weekCounts(ready) || <Link href="/agenda?new=true">Programar una cita</Link>}</p>
            {ready.total > 0 && (
              <div className="day-week-legend" aria-hidden="true">
                <span><i className="is-done" />Hechas</span>
                <span><i className="is-ahead" />Por hacer</span>
                {ready.unclosed > 0 && <span><i className="is-unclosed" />Sin cerrar</span>}
              </div>
            )}
          </>
        )}
      </div>
      {ready && ready.total > 0 && (
        <ul className="day-week-bars">
          {ready.days.map((day) => (
            <li key={day.key} className={day.today ? 'is-today' : undefined}>
              <span className="sr-only">{day.label}: {day.total === 0 ? 'sin sesiones' : `${sessionsLabel(day.total)}, ${weekCounts(day)}`}.</span>
              <span className="day-week-column" aria-hidden="true"><b>{day.total}</b>{bar('unclosed', day.unclosed)}{bar('ahead', day.ahead)}{bar('done', day.done)}</span>
              <span className="day-week-day" aria-hidden="true">{day.today ? 'Hoy' : day.short}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
