'use client';

import { RefObject, useCallback, useEffect, useId, useRef, useState } from 'react';
import type { SessionSeriesFrequency } from '@asepsico/contracts';
import { DateField } from './DateTimeFields';
import Icon from './Icon';
import {
  fetchSeriesScope,
  followingKeptTitle,
  followingSummary,
  followingUnavailable,
  professionalScopeText,
  keptRows,
  NO_REPLACEMENT_NOTE,
  previewTitle,
  PREVIEW_SCOPE_NOTE,
  RepeatField,
  RepeatForm,
  SeriesAction,
  SeriesChoice,
  SeriesResult,
  SeriesRow,
  SESSION_SERIES_MAX,
  SessionSeriesPreview,
  SessionSeriesScope,
  skippedRows,
} from '@/lib/session-series';

/* Piezas de las citas que se repiten. Solo fechas, horas y motivos administrativos: nada clínico. */

/** Lista de fechas con su motivo. El estado va siempre en texto; el icono y el color solo acompañan. */
export function SeriesRows({ rows, okText, badText }: { rows: SeriesRow[]; okText?: string; badText?: string }) {
  return (
    <ul className="cp-rows">
      {rows.map((row) => (
        <li key={row.key} className={row.reason ? 'is-out' : undefined}>
          <Icon name={row.reason ? 'alert' : 'check'} size={16} />
          <span>
            <strong>{row.label}</strong>
            <small>{row.reason ? `${badText ? `${badText}: ` : ''}${row.reason}` : okText}</small>
          </span>
        </li>
      ))}
    </ul>
  );
}

/* ---------- Alta: «Repetir» ---------- */

type RepeatFieldsProps = {
  enabled: boolean;
  form: RepeatForm;
  onToggle: (enabled: boolean) => void;
  onChange: (form: RepeatForm) => void;
  errorField: RepeatField | null;
  errorId: string;
  countRef: RefObject<HTMLInputElement | null>;
  untilRef: RefObject<HTMLButtonElement | null>;
  /** Día de la primera cita: el calendario de «Último día» se abre en ese mes. */
  startDay?: string;
};

export function RepeatFields({ enabled, form, onToggle, onChange, errorField, errorId, countRef, untilRef, startDay }: RepeatFieldsProps) {
  const id = useId();
  const invalid = (field: RepeatField) => (errorField === field ? { 'aria-invalid': true, 'aria-describedby': errorId } : {});
  return (
    <div className="agenda-form-notes cp-repeat">
      <label className="cp-toggle">
        <input type="checkbox" checked={enabled} onChange={(event) => onToggle(event.target.checked)} aria-describedby={`${id}-help`} />
        <span>
          <strong>Repetir</strong>
          <small id={`${id}-help`}>Crea de una vez varias citas el mismo día de la semana y a la misma hora.</small>
        </span>
      </label>
      {enabled && (
        <div className="cp-repeat-fields" role="group" aria-label="Cómo se repite la cita">
          <label>
            <span>Frecuencia</span>
            <select value={form.frequency} onChange={(event) => onChange({ ...form, frequency: event.target.value as SessionSeriesFrequency })}>
              <option value="WEEKLY">Cada semana</option>
              <option value="BIWEEKLY">Cada dos semanas</option>
            </select>
          </label>
          <label>
            <span>Termina</span>
            <select value={form.ends} onChange={(event) => onChange({ ...form, ends: event.target.value as RepeatForm['ends'] })}>
              <option value="COUNT">Tras un número de citas</option>
              <option value="UNTIL">En una fecha</option>
            </select>
          </label>
          {form.ends === 'COUNT' ? (
            <label>
              <span>Número de citas</span>
              <input ref={countRef} type="number" inputMode="numeric" min={2} max={SESSION_SERIES_MAX} step={1} required value={form.count} onChange={(event) => onChange({ ...form, count: event.target.value })} {...invalid('count')} />
              <small>De 2 a {SESSION_SERIES_MAX}, contando la primera.</small>
            </label>
          ) : (
            <DateField
              label="Último día"
              buttonRef={untilRef}
              value={form.until}
              onChange={(until) => onChange({ ...form, until })}
              openAt={startDay}
              invalid={errorField === 'until'}
              describedBy={errorField === 'until' ? errorId : undefined}
              hint={`Ese día incluido. Máximo ${SESSION_SERIES_MAX} citas.`}
            />
          )}
        </div>
      )}
    </div>
  );
}

/** Lista de fechas antes de crear. El título recibe el foco al aparecer (y así se lee). */
export function SeriesPreviewPanel({ preview, headingRef }: { preview: SessionSeriesPreview; headingRef: RefObject<HTMLHeadingElement | null> }) {
  const id = useId();
  const missing = preview.total - preview.available;
  const browserZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return (
    <section className="agenda-form-notes cp-panel" aria-labelledby={`${id}-title`}>
      <h3 id={`${id}-title`} ref={headingRef} tabIndex={-1}>{previewTitle(preview)}</h3>
      {missing > 0 && preview.available > 0 && <p>{NO_REPLACEMENT_NOTE}</p>}
      {preview.available === 0 && <p>Prueba con otro día u otra hora.</p>}
      <SeriesRows rows={skippedRows(preview.dates, preview.timeZone)} okText="Se creará" badText="No se creará" />
      <p className="cp-note">{PREVIEW_SCOPE_NOTE}</p>
      {browserZone !== preview.timeZone && <p className="cp-note">Horas en la zona horaria de la consulta ({preview.timeZone}).</p>}
    </section>
  );
}

/* ---------- Mover y cancelar: «Solo esta» o «Esta y las siguientes» ---------- */

export type SeriesScopeState = { scope: SessionSeriesScope | null; loading: boolean; failed: boolean; reload: () => void };

/** A cuántas citas afectaría «Esta y las siguientes». Sin id no se pide nada. */
export function useSeriesScope(sessionId: string | null): SeriesScopeState {
  const [state, setState] = useState<{ scope: SessionSeriesScope | null; loading: boolean; failed: boolean }>({ scope: null, loading: Boolean(sessionId), failed: false });
  const turn = useRef(0);
  const reload = useCallback(() => {
    const current = ++turn.current;
    if (!sessionId) { setState({ scope: null, loading: false, failed: false }); return; }
    setState({ scope: null, loading: true, failed: false });
    fetchSeriesScope(sessionId).then(
      (scope) => { if (turn.current === current) setState({ scope, loading: false, failed: false }); },
      () => { if (turn.current === current) setState({ scope: null, loading: false, failed: true }); },
    );
  }, [sessionId]);
  useEffect(() => { reload(); return () => { turn.current += 1; }; }, [reload]);
  return { ...state, reload };
}

type SeriesScopeFieldsProps = {
  action: SeriesAction;
  state: SeriesScopeState;
  choice: SeriesChoice;
  onChoice: (choice: SeriesChoice) => void;
  timeZone: string;
  /** Nombre del profesional de la cita. */
  professional: string;
  disabled?: boolean;
  firstRef?: RefObject<HTMLInputElement | null>;
};

export function SeriesScopeFields({ action, state, choice, onChoice, timeZone, professional, disabled, firstRef }: SeriesScopeFieldsProps) {
  const id = useId();
  const { scope, loading, failed, reload } = state;
  const unavailable = scope ? followingUnavailable(scope, action) : null;
  const kept = scope && !unavailable && action === 'move' ? scope.move.kept : [];
  return (
    <fieldset className="xa-fieldset cp-scope" disabled={disabled}>
      <legend>Esta cita se repite. ¿Qué quieres {action === 'move' ? 'mover' : 'cancelar'}?</legend>
      <div className="xa-options">
        <label className={`xa-option${choice === 'one' ? ' is-selected' : ''}`}>
          <input ref={firstRef} type="radio" name={`${id}-scope`} value="one" checked={choice === 'one'} onChange={() => onChoice('one')} />
          <span>Solo esta<small>Las demás se quedan como están.</small></span>
        </label>
        <label className={`xa-option${choice === 'following' ? ' is-selected' : ''}${unavailable ? ' is-disabled' : ''}`}>
          <input type="radio" name={`${id}-scope`} value="following" checked={choice === 'following'} disabled={!scope || Boolean(unavailable)} onChange={() => onChoice('following')} aria-describedby={`${id}-following`} />
          <span>
            Esta y las siguientes
            <small id={`${id}-following`}>
              {loading && 'Mirando cuántas citas son…'}
              {failed && 'No hemos podido mirar cuántas citas son.'}
              {scope && (unavailable ?? (scope[action].count === 2 ? 'Son 2 citas.' : `Son ${scope[action].count} citas.`))}
            </small>
          </span>
        </label>
      </div>
      {failed && <button type="button" className="small-secondary cp-retry" onClick={reload}>Volver a mirarlo</button>}
      <div aria-live="polite">
        {choice === 'following' && scope && !unavailable && (
          <div className="cp-effect">
            <p><strong>{professionalScopeText(action, professional)}</strong></p>
            <p>{followingSummary(scope, action, timeZone)}</p>
            {kept.length > 0 && (
              <>
                <p>{followingKeptTitle(kept.length)}</p>
                <SeriesRows rows={keptRows(kept, timeZone)} />
              </>
            )}
          </div>
        )}
      </div>
    </fieldset>
  );
}

/** Resultado: qué se ha hecho y, si alguna fecha se ha quedado fuera, cuál y por qué. */
export function SeriesResultDetails({ result }: { result: SeriesResult }) {
  return (
    <>
      <p>{result.text}</p>
      {result.rows.length > 0 && (
        <>
          <p>{result.listTitle}</p>
          <SeriesRows rows={result.rows} />
        </>
      )}
    </>
  );
}
