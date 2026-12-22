'use client';

import { FormEvent, useEffect, useId, useRef, useState } from 'react';
import { DEFAULT_TIME_ZONE, fetchWorkspaceTimeZone } from '@/lib/reschedule';
import { apiErrorCode } from '@/lib/api';
import { cancelledResult, cancelSeries, countCitas, followingUnavailable, professionalName, SeriesChoice, seriesDateTimeLabel, seriesErrorMessage, SeriesResult } from '@/lib/session-series';
import { CANCEL_PATIENT_NOTICE } from '@/lib/session-outcome';
import { SeriesScopeFields, useSeriesScope } from './SessionSeries';

type Props = {
  /** Cita futura que se repite, o null si el diálogo está cerrado. */
  session: { id: string; startsAt: string; therapist?: { firstName?: string | null; lastName?: string | null } | null } | null;
  patientName: string;
  onClose: () => void;
  /** «Solo esta»: la cancelación de siempre. */
  onCancelOne: () => void;
  onCancelled: (result: SeriesResult) => void;
};

/**
 * Cancelar una cita que se repite: «Solo esta» (marcada al abrir) o «Esta y las siguientes». Antes de
 * confirmar dice cuántas se cancelan, hasta cuándo y cuáles se quedan. <dialog> nativo: foco
 * atrapado, Escape cierra y el foco vuelve al botón que lo abrió.
 */
export default function CancelSeriesDialog({ session, patientName, onClose, onCancelOne, onCancelled }: Props) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const firstRef = useRef<HTMLInputElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const busyRef = useRef(false);
  const [choice, setChoice] = useState<SeriesChoice>('one');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [timeZone, setTimeZone] = useState(DEFAULT_TIME_ZONE);
  const scopeState = useSeriesScope(session?.id ?? null);
  const id = useId();
  const open = session !== null;

  useEffect(() => {
    let cancelled = false;
    if (open) void fetchWorkspaceTimeZone().then((tz) => { if (!cancelled) setTimeZone(tz); });
    return () => { cancelled = true; };
  }, [open]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      returnFocusRef.current = document.activeElement as HTMLElement | null;
      setChoice('one'); setError(''); setBusy(false);
      busyRef.current = false;
      dialog.showModal();
      requestAnimationFrame(() => firstRef.current?.focus());
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  function handleClosed() {
    onClose();
    const target = returnFocusRef.current;
    returnFocusRef.current = null;
    if (target && document.contains(target)) target.focus();
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!session || busyRef.current) return;
    if (choice === 'one') {
      busyRef.current = true;
      dialogRef.current?.close();
      onCancelOne();
      return;
    }
    busyRef.current = true;
    setBusy(true); setError('');
    try {
      const result = cancelledResult(patientName, await cancelSeries(session.id), timeZone, CANCEL_PATIENT_NOTICE);
      dialogRef.current?.close();
      onCancelled(result);
    } catch (err) {
      setError(seriesErrorMessage(err, 'cancel'));
      // Algo cambió entre la consulta y la confirmación: se enseña el recuento nuevo antes de repetir.
      if (apiErrorCode(err) === 'SERIES_CHANGED') scopeState.reload();
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  const { scope } = scopeState;
  const canFollow = scope !== null && followingUnavailable(scope, 'cancel') === null;
  return (
    <dialog
      ref={dialogRef}
      className="agenda-modal reason-dialog xa-dialog-small cp-dialog"
      aria-labelledby={`${id}-title`}
      aria-describedby={`${id}-desc`}
      onClose={handleClosed}
      onCancel={(event) => { if (busy) event.preventDefault(); }}
    >
      {session && (
        <form onSubmit={submit} noValidate>
          <div className="agenda-modal-header">
            <div>
              <h2 id={`${id}-title`}>Cancelar la cita de {patientName}</h2>
              <p id={`${id}-desc`} className="reason-dialog-desc">Es la del {seriesDateTimeLabel(session.startsAt, timeZone)}.</p>
            </div>
            <button type="button" aria-label="Cerrar" disabled={busy} onClick={() => dialogRef.current?.close()}>×</button>
          </div>
          <SeriesScopeFields action="cancel" state={scopeState} choice={choice} onChoice={(next) => { setChoice(next); setError(''); }} timeZone={timeZone} professional={professionalName(session.therapist)} disabled={busy} firstRef={firstRef} />
          <p className="cp-warning">{CANCEL_PATIENT_NOTICE}</p>
          {error && <p className="agenda-error reason-dialog-error" role="alert">{error}</p>}
          <div className="agenda-modal-actions">
            <button type="button" className="agenda-cancel-button" disabled={busy} onClick={() => dialogRef.current?.close()}>Volver sin cancelar</button>
            <button type="submit" className="button" disabled={busy || (choice === 'following' && !canFollow)}>
              {busy ? 'Cancelando…' : choice === 'one' ? 'Cancelar solo esta' : scope && canFollow ? `Cancelar ${countCitas(scope.cancel.count)}` : 'Cancelar citas'}
            </button>
          </div>
        </form>
      )}
    </dialog>
  );
}
