'use client';

import { FormEvent, useEffect, useId, useRef, useState } from 'react';
import type { RecordPaymentRequest } from '@asepsico/contracts';
import { PAYMENT_METHOD_LABELS } from '@/lib/billing';
import { dayIn, formatDay, oldestPaymentDay, paymentDayError } from '@/lib/payment-date';

export type PaymentInput = { amountCents: number; method: RecordPaymentRequest['method']; day: string };

type Props = {
  /** Cobro que se paga; null = cerrado. */
  charge: { id: string; title: string; pendingCents: number; payments: { id: string; amountCents: number; method: string; paidAt: string }[] } | null;
  /** Zona de la consulta: decide qué día es hoy. */
  timeZone: string;
  /** Fecha con la que se abre (hoy o la última usada). */
  initialDay: string;
  /** Intento anterior de este cobro que quedó sin respuesta. Sin `checked`, importe, método y fecha no se cambian. */
  unconfirmed?: { input: PaymentInput; checked: boolean };
  /** Vuelve a cargar los pagos del cobro. Devuelve el error, o null si han llegado. */
  onCheck: () => Promise<string | null>;
  /** Devuelve un mensaje de error para mostrarlo dentro del diálogo, o null si ha ido bien. */
  onConfirm: (input: PaymentInput) => Promise<string | null>;
  onClose: () => void;
};

const money = (cents: number) => new Intl.NumberFormat('es-ES', { style: 'currency', currency: 'EUR' }).format(cents / 100);

/**
 * Registrar un pago: importe, método y fecha. <dialog> nativo, como ReasonDialog. La fecha con la que
 * se va a guardar se lee siempre justo encima del botón y destaca si no es hoy, porque se conserva de
 * un pago al siguiente.
 */
export default function PaymentDialog({ charge, timeZone, initialDay, unconfirmed, onCheck, onConfirm, onClose }: Props) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const amountRef = useRef<HTMLInputElement>(null);
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState<PaymentInput['method']>('CARD');
  const [day, setDay] = useState('');
  const [today, setToday] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const id = useId();
  const chargeId = charge?.id ?? null;
  const locked = Boolean(unconfirmed) && !unconfirmed!.checked;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (charge && !dialog.open) {
      returnFocusRef.current = document.activeElement as HTMLElement | null;
      // Un intento sin comprobar se retoma tal cual: repetirlo igual no lo duplica.
      const resume = locked ? unconfirmed!.input : null;
      setAmount(String((resume?.amountCents ?? charge.pendingCents) / 100).replace('.', ',')); setMethod(resume?.method ?? 'CARD');
      setDay(resume?.day ?? initialDay); setToday(dayIn(Date.now(), timeZone));
      setError(''); setBusy(false);
      dialog.showModal();
      requestAnimationFrame(() => amountRef.current?.focus());
    } else if (!charge && dialog.open) {
      dialog.close();
    }
  }, [chargeId]);

  function handleClosed() {
    onClose();
    const target = returnFocusRef.current;
    returnFocusRef.current = null;
    // Al siguiente turno: justo después de guardar, el botón que abrió el diálogo aún está desactivado.
    if (target) setTimeout(() => { if (document.contains(target)) target.focus(); }, 0);
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    const now = dayIn(Date.now(), timeZone);
    if (now !== today && !locked) {
      // Se ha quedado abierto y ya es otro día: nada de guardar una fecha que nadie ha vuelto a mirar.
      setToday(now); setDay(now);
      setError('Ha cambiado el día y la fecha ha vuelto a hoy. Revísala y pulsa otra vez.');
      return;
    }
    const amountCents = Math.round(Number(amount.trim().replace(',', '.')) * 100);
    if (!Number.isFinite(amountCents) || amountCents <= 0) { setError('Revisa el importe del pago.'); return; }
    const wrongDay = paymentDayError(day, now);
    if (wrongDay) { setError(wrongDay); return; }
    setBusy(true); setError('');
    const failure = await onConfirm({ amountCents, method, day });
    setBusy(false);
    if (failure) setError(failure);
    else dialogRef.current?.close();
  }

  async function check() {
    setBusy(true); setError('');
    const failure = await onCheck();
    setBusy(false);
    if (failure) setError(failure);
  }

  const validDay = Boolean(today) && !paymentDayError(day, today);
  const describedBy = error ? `${id}-error` : undefined;

  return <dialog
    ref={dialogRef}
    className="agenda-modal reason-dialog payment-dialog"
    aria-labelledby={`${id}-title`}
    aria-describedby={`${id}-desc`}
    onClose={handleClosed}
    onCancel={(event) => { if (busy) event.preventDefault(); }}
  >
    {charge && <form onSubmit={submit} noValidate>
      <div className="agenda-modal-header">
        <div>
          <h2 id={`${id}-title`}>Registrar pago</h2>
          <p id={`${id}-desc`} className="reason-dialog-desc">{charge.title}. Pendiente: {money(charge.pendingCents)}.</p>
        </div>
        <button type="button" aria-label="Cerrar" disabled={busy} onClick={() => dialogRef.current?.close()}>×</button>
      </div>
      <div className="payment-fields">
        <label className="field">Importe (€)
          <input ref={amountRef} inputMode="decimal" autoComplete="off" readOnly={locked} value={amount} aria-describedby={describedBy} onChange={(event) => { setAmount(event.target.value); setError(''); }} />
        </label>
        <label className="field">Método
          <select disabled={locked} value={method} onChange={(event) => setMethod(event.target.value as PaymentInput['method'])}>
            {Object.entries(PAYMENT_METHOD_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
        <label className="field payment-day">Fecha del pago
          <input type="date" required readOnly={locked} value={day} min={today ? oldestPaymentDay(today) : undefined} max={today || undefined} aria-describedby={describedBy} onChange={(event) => { setDay(event.target.value); setError(''); }} />
        </label>
      </div>
      {error && <p id={`${id}-error`} className="agenda-error reason-dialog-error" role="alert">{error}</p>}
      {unconfirmed && <div className="payment-check" role="status">
        {locked
          ? <><p>Para cambiar los datos, comprueba antes si se guardó.</p><button type="button" className="button secondary" disabled={busy} onClick={() => void check()}>Comprobar pagos</button></>
          : <><strong>Pagos que constan en este cobro</strong>{charge.payments.length
            ? <ul>{charge.payments.map((payment) => <li key={payment.id}><span>{formatDay(dayIn(payment.paidAt, timeZone))} · {PAYMENT_METHOD_LABELS[payment.method] ?? payment.method}</span><span>{money(payment.amountCents)}</span></li>)}</ul>
            : <p>Ninguno por ahora.</p>}</>}
      </div>}
      <div className={`payment-when${validDay && day !== today ? ' is-other' : ''}`}>
        <span aria-live="polite">{!validDay ? 'Elige la fecha del pago.' : day === today ? 'Se guardará con fecha de hoy.' : <>Se guardará con fecha <strong>{formatDay(day)}</strong>.</>}</span>
        {day !== today && !locked && <button type="button" disabled={busy} onClick={() => { setDay(today); setError(''); }}>Poner hoy</button>}
      </div>
      <div className="agenda-modal-actions">
        <button type="button" className="agenda-cancel-button" disabled={busy} onClick={() => dialogRef.current?.close()}>Cancelar</button>
        <button type="submit" className="button primary" disabled={busy}>{busy ? 'Guardando…' : 'Registrar pago'}</button>
      </div>
    </form>}
  </dialog>;
}
