'use client';

import { FormEvent, useEffect, useId, useRef, useState } from 'react';
import {
  buildRescheduleRange,
  DURATION_OPTIONS,
  fetchWorkspaceTimeZone,
  PENDING_REQUESTS_NOTICE,
  ReschedulableSession,
  rescheduleDefaults,
  rescheduleErrorField,
  rescheduleErrorMessage,
  rescheduleSession,
} from '@/lib/reschedule';
import { apiErrorCode } from '@/lib/api';
import { zonedParts } from '@/lib/booking';
import {
  conflictRows,
  countCitas,
  DOUBLE_CLICK_MS,
  followingUnavailable,
  moveAnywayLabel,
  movedResult,
  professionalName,
  rescheduleSeries,
  SeriesChoice,
  seriesConflicts,
  seriesErrorMessage,
  SeriesResult,
} from '@/lib/session-series';
import { CANCEL_PATIENT_NOTICE } from '@/lib/session-outcome';
import { DateField, HeldTimeNotice, TimeField } from './DateTimeFields';
import { SeriesRows, SeriesScopeFields, useSeriesScope } from './SessionSeries';

type Field = 'date' | 'time' | 'duration';

export type RescheduleSessionFormProps<T> = {
  /** `seriesId`: la cita se repite y se puede elegir «Esta y las siguientes». */
  session: ReschedulableSession & { seriesId?: string | null; therapist?: { id: string; firstName?: string | null; lastName?: string | null } | null };
  /** Nombre del paciente para el encabezado (dato administrativo, como en la agenda). */
  patientName?: string;
  onCancel: () => void;
  onSaved: (updated: T | null, range: { startsAt: string; endsAt: string }, timeZone: string, series?: SeriesResult) => void;
  /** Zona horaria de la consulta; si no llega, se pide a la API (GET /scheduling/time-zone). */
  timeZone?: string;
  /** Solo para tests: fecha "ahora". */
  now?: Date;
  /** Solo para tests: sustituye la llamada a la API. */
  submit?: (sessionId: string, body: { startsAt: string; endsAt: string }) => Promise<T>;
};

/**
 * Formulario «Cambiar fecha u hora» de una cita programada: fecha, hora y duración.
 * Usa el estilo `.agenda-form` de la agenda. Los errores se anuncian (role="alert") y el foco va al
 * campo que hay que corregir.
 *
 * Si la cita se repite, se elige «Solo esta» (como siempre) o «Esta y las siguientes». Si alguna de las
 * siguientes no cabe, la API no mueve ninguna: se enseñan y solo se sigue sin ellas si se acepta.
 */
export default function RescheduleSessionForm<T>(props: RescheduleSessionFormProps<T>) {
  const [timeZone, setTimeZone] = useState(props.timeZone ?? '');
  useEffect(() => {
    if (props.timeZone) return;
    let cancelled = false;
    void fetchWorkspaceTimeZone().then((tz) => { if (!cancelled) setTimeZone(tz); });
    return () => { cancelled = true; };
  }, [props.timeZone]);

  if (!timeZone) {
    return (
      <section className="dashboard-card agenda-form-card reschedule-card">
        <p className="reschedule-hint" role="status">Preparando el formulario…</p>
      </section>
    );
  }
  return <RescheduleFields<T> {...props} timeZone={timeZone} />;
}

function RescheduleFields<T>({ session, patientName, onCancel, onSaved, now, submit, timeZone }: RescheduleSessionFormProps<T> & { timeZone: string }) {
  const initial = rescheduleDefaults(session, timeZone);
  const browserZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const durations: number[] = (DURATION_OPTIONS as readonly number[]).includes(initial.duration)
    ? [...DURATION_OPTIONS]
    : [...DURATION_OPTIONS, initial.duration].sort((a, b) => a - b);
  const [date, setDate] = useState(initial.date);
  const [time, setTime] = useState(initial.time);
  const [duration, setDuration] = useState(initial.duration);
  const [heldTime, setHeldTime] = useState('');
  const [error, setError] = useState('');
  const [errorField, setErrorField] = useState<Field | null>(null);
  const [saving, setSaving] = useState(false);
  const isSeries = Boolean(session.seriesId);
  const scopeState = useSeriesScope(isSeries ? session.id : null);
  const [choice, setChoice] = useState<SeriesChoice>('one');
  const [conflicts, setConflicts] = useState<ReturnType<typeof seriesConflicts>>(null);
  const conflictHeading = useRef<HTMLHeadingElement>(null);
  const conflictsShownAt = useRef(0);
  const savingRef = useRef(false);
  const canFollow = scopeState.scope !== null && followingUnavailable(scopeState.scope, 'move') === null;
  const id = useId();
  const refs = {
    date: useRef<HTMLButtonElement>(null),
    time: useRef<HTMLInputElement>(null),
    duration: useRef<HTMLSelectElement>(null),
  };

  // Al abrir, el foco va a la fecha (teclado y lectores de pantalla saben dónde están).
  useEffect(() => {
    refs.date.current?.focus();
  }, []);

  useEffect(() => {
    if (conflicts) conflictHeading.current?.focus();
  }, [conflicts]);

  /** Cualquier cambio de fecha, hora, duración o alcance deja sin valor el error y los choques anteriores. */
  function changed() {
    setError('');
    setErrorField(null);
    setConflicts(null);
  }

  function fail(message: string, field: Field | null) {
    setError(message);
    setErrorField(field);
    if (field) refs[field].current?.focus();
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (savingRef.current) return;
    if (conflicts && Date.now() - conflictsShownAt.current < DOUBLE_CLICK_MS) return;
    const result = buildRescheduleRange({ date, time, duration }, session, now ?? new Date(), timeZone);
    if ('error' in result) {
      fail(result.error, result.field);
      return;
    }
    if (isSeries && choice === 'following') {
      await saveFollowing(result.range);
      return;
    }
    try {
      savingRef.current = true;
      setSaving(true);
      setError('');
      setErrorField(null);
      const updated = await (submit ?? rescheduleSession<T>)(session.id, result.range);
      onSaved(updated ?? null, result.range, timeZone);
    } catch (err) {
      fail(rescheduleErrorMessage(err), rescheduleErrorField(err));
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  async function saveFollowing(range: { startsAt: string; endsAt: string }) {
    if (!canFollow) return;
    try {
      savingRef.current = true;
      setSaving(true);
      setError('');
      setErrorField(null);
      // `skipConflicts` solo viaja si la lista de las que no caben está en pantalla y se ha aceptado.
      const result = await rescheduleSeries(session.id, conflicts ? { ...range, skipConflicts: true } : range);
      onSaved(null, range, timeZone, movedResult(patientName || 'este paciente', result, timeZone, CANCEL_PATIENT_NOTICE));
    } catch (err) {
      const found = seriesConflicts(err);
      if (found) {
        conflictsShownAt.current = Date.now();
        setConflicts(found);
        return;
      }
      setConflicts(null);
      if (apiErrorCode(err) === 'SERIES_CHANGED') scopeState.reload();
      fail(seriesErrorMessage(err, 'move'), apiErrorCode(err) === 'START_TOO_FAR' ? 'date' : rescheduleErrorField(err));
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  const errorId = `${id}-error`;
  const describedBy = (field: Field) => (error && errorField === field ? errorId : undefined);

  return (
    <section className="dashboard-card agenda-form-card reschedule-card" aria-labelledby={`${id}-title`}>
      <div className="card-heading">
        <div>
          <p className="eyebrow">Mover cita</p>
          <h2 id={`${id}-title`}>Cambiar fecha u hora{patientName ? ` · ${patientName}` : ''}</h2>
        </div>
        <button type="button" className="small-secondary" onClick={onCancel}>Cerrar</button>
      </div>

      <form className="agenda-form" onSubmit={handleSubmit} noValidate>
        <DateField
          label="Fecha"
          name="date"
          buttonRef={refs.date}
          value={date}
          onChange={(value) => { setDate(value); changed(); }}
          today={zonedParts((now ?? new Date()).toISOString(), timeZone).dateKey}
          invalid={errorField === 'date'}
          describedBy={describedBy('date')}
        />

        <TimeField
          label="Hora"
          name="time"
          inputRef={refs.time}
          value={time}
          onChange={(value) => { setTime(value); changed(); }}
          onHeld={setHeldTime}
          invalid={errorField === 'time'}
          describedBy={describedBy('time')}
        />

        <label>
          <span>Duración</span>
          <select
            ref={refs.duration}
            name="duration"
            value={duration}
            onChange={(event) => { setDuration(Number(event.target.value)); changed(); }}
            aria-invalid={errorField === 'duration' || undefined}
            aria-describedby={describedBy('duration')}
          >
            {durations.map((minutes) => <option key={minutes} value={minutes}>{minutes} min</option>)}
          </select>
        </label>

        {isSeries && (
          <div className="agenda-form-notes">
            <SeriesScopeFields action="move" state={scopeState} choice={choice} onChoice={(next) => { setChoice(next); changed(); }} timeZone={timeZone} professional={professionalName(session.therapist)} disabled={saving} />
          </div>
        )}

        {conflicts && (
          <section className="agenda-form-notes cp-panel" aria-labelledby={`${id}-conflicts`}>
            <h3 id={`${id}-conflicts`} ref={conflictHeading} tabIndex={-1}>
              Todavía no se ha movido nada: {conflicts.conflicts.length === 1 ? '1 cita no cabe' : `${conflicts.conflicts.length} citas no caben`} en el nuevo horario
            </h3>
            <p>Puedes elegir otra hora o mover las demás. {conflicts.conflicts.length === 1 ? 'Esta se quedaría como está:' : 'Estas se quedarían como están:'}</p>
            <SeriesRows rows={conflictRows(conflicts.conflicts, timeZone)} />
          </section>
        )}

        <div className="agenda-form-notes reschedule-feedback" aria-live="polite">
          {error
            ? <p id={errorId} className="agenda-error" role="alert">{error}</p>
            : (
              <p className="reschedule-hint">
                Se mantienen el paciente, el profesional y el tipo de sesión; solo cambian la fecha, la hora y la duración.
                {' '}{isSeries && choice === 'following' ? 'Si había solicitudes pendientes del paciente sobre estas citas, se cerrarán.' : PENDING_REQUESTS_NOTICE}
                {isSeries && <> {CANCEL_PATIENT_NOTICE}</>}
                {browserZone !== timeZone && <> Horas en la zona horaria de la consulta ({timeZone}).</>}
              </p>
            )}
        </div>

        <div className="agenda-form-actions">
          <HeldTimeNotice time={heldTime} />
          <button type="button" className="small-secondary" onClick={onCancel} disabled={saving}>Cancelar</button>
          {conflicts && (
            <button type="button" className="small-secondary" disabled={saving} onClick={() => { changed(); refs.time.current?.focus(); }}>Elegir otra hora</button>
          )}
          <button type="submit" className="primary-action" disabled={saving || (choice === 'following' && !canFollow)}>
            {saving
              ? 'Guardando…'
              : conflicts
                ? moveAnywayLabel(conflicts.movable, conflicts.conflicts.length)
                : choice === 'following' && canFollow && scopeState.scope
                  ? `Mover ${countCitas(scopeState.scope.move.count)}`
                  : 'Guardar cambio'}
          </button>
        </div>
      </form>
    </section>
  );
}
