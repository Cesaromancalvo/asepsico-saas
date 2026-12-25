'use client';

import { type FormEvent, useEffect, useId, useRef, useState } from 'react';
import type { PortalAccountContract, PortalAccountStatus, PortalCodeBlockedReason } from '@asepsico/contracts';
import { formatDateTime, formatTime } from '@/lib/portal-signup';

const STATUS_LABEL: Record<PortalAccountStatus, string> = { PENDING: 'Pendiente de contraseña', ACTIVE: 'Activa', DISABLED: 'Desactivada' };
const STATUS_TONE: Record<PortalAccountStatus, string> = { PENDING: 'pending', ACTIVE: 'ready', DISABLED: 'blocked' };
const CODE_LABEL: Record<PortalAccountStatus, string> = {
  PENDING: 'Mostrar código', ACTIVE: 'Dar código para contraseña nueva', DISABLED: 'Dar código para reactivar',
};
const NOT_TREATING_TEXT = 'El código para elegir contraseña se lo da el profesional que le atiende, con su proceso activo.';
const BLOCKED_TEXT: Record<PortalCodeBlockedReason, string> = {
  PATIENT_CLOSED: 'El paciente está archivado o sus datos están bloqueados: no se le puede dar un código.',
  ACCESS_MODE: 'El modo de acceso de este paciente no incluye esta cuenta: ahora no se le puede dar un código.',
  GUARDIAN_NOT_AVAILABLE: 'Las cuentas de tutor todavía no se pueden activar. Queda preparada para cuando estén disponibles.',
  OTHER_ACCOUNT: 'El paciente ya usa otra cuenta. Esta se queda desactivada.',
  EMAIL_RELEASED: 'Su correo anterior se liberó. El profesional que le atiende tiene que ponerle uno nuevo antes de darle un código.',
  NOT_TREATING: NOT_TREATING_TEXT,
};

export function accountOwner(account: Pick<PortalAccountContract, 'accessorType' | 'guardianName' | 'guardianRelationship'>): string {
  if (account.accessorType === 'PATIENT') return 'El paciente';
  return `Tutor: ${account.guardianName || 'sin nombre'}${account.guardianRelationship ? ` (${account.guardianRelationship})` : ''}`;
}

type Props = {
  account: PortalAccountContract;
  busy: boolean;
  /** Las dos devuelven el texto del error, o '' si ha ido bien. */
  onIssue: (account: PortalAccountContract) => Promise<string>;
  onChangeEmail: (account: PortalAccountContract, email: string) => Promise<string>;
  onPrepareAgain: (account: PortalAccountContract) => void;
};

/** Una cuenta del portal. Los botones salen de `canIssueCode` y `canChangeEmail`: la regla la decide la API. */
export default function PortalAccountCard({ account, busy, onIssue, onChangeEmail, onPrepareAgain }: Props) {
  const id = useId();
  const [step, setStep] = useState<'idle' | 'code' | 'email'>('idle');
  const [email, setEmail] = useState('');
  const [error, setError] = useState('');
  const panel = useRef<HTMLHeadingElement>(null);
  // La cuenta se vuelve a pedir tras cada cambio: si ya no puede, el paso abierto se cierra solo.
  const view = (step === 'code' && !account.canIssueCode) || (step === 'email' && !account.canChangeEmail) ? 'idle' : step;
  useEffect(() => { if (view !== 'idle') panel.current?.focus(); }, [view, account.email]);

  function open(next: 'code' | 'email') { setEmail(''); setError(''); setStep(next); }
  function back() {
    setError(''); setStep('idle');
    requestAnimationFrame(() => document.getElementById(`${id}-${step}`)?.focus());
  }
  async function finish(change: Promise<string>) {
    setError('');
    const failure = await change;
    if (failure) setError(failure); else setStep('idle');
  }
  function saveEmail(event: FormEvent) {
    event.preventDefault();
    void finish(onChangeEmail(account, email.trim()));
  }

  // Tras liberarlo, la API deja una dirección técnica que no es un correo.
  const released = account.email.endsWith('.invalid');
  const guardian = account.accessorType === 'GUARDIAN';
  const canPrepareAgain = account.status === 'DISABLED' && !account.canIssueCode && (account.codeBlockedReason === 'NOT_TREATING' || account.codeBlockedReason === 'GUARDIAN_NOT_AVAILABLE');
  const alert = error && <p className="agenda-error" role="alert">{error}</p>;
  return (
    <li className="pa-account">
      <div className="pa-account-head">
        <div>
          <strong>{accountOwner(account)}</strong>
          <span className="ps-break">{released ? 'Sin correo' : account.email}</span>
        </div>
        <span className={`status-pill ${STATUS_TONE[account.status]}`}>{STATUS_LABEL[account.status]}</span>
      </div>
      <p className="pa-account-meta">
        {account.lastLoginAt ? `Último acceso: ${formatDateTime(account.lastLoginAt)}.` : 'Todavía no ha entrado.'}
        {account.codeExpiresAt && ` Tiene un código sin usar que caduca a las ${formatTime(account.codeExpiresAt)}.`}
      </p>
      {!account.canIssueCode && <p className="pa-account-meta">{BLOCKED_TEXT[account.codeBlockedReason ?? 'NOT_TREATING'] ?? NOT_TREATING_TEXT}</p>}

      {view === 'idle' && alert}
      {view === 'idle' && (account.canIssueCode || account.canChangeEmail || canPrepareAgain) && (
        <div className="pa-actions">
          {account.canIssueCode && <button type="button" id={`${id}-code`} className="button" disabled={busy} onClick={() => open('code')}>{CODE_LABEL[account.status]}</button>}
          {canPrepareAgain && <button type="button" className="button secondary" disabled={busy} onClick={() => onPrepareAgain(account)}>Volver a preparar</button>}
          {account.canChangeEmail && <button type="button" id={`${id}-email`} className="button secondary" disabled={busy} onClick={() => open('email')}>{released ? 'Poner correo' : 'Cambiar correo'}</button>}
        </div>
      )}

      {view === 'code' && (
        <div className="ps-confirm" role="group" aria-labelledby={`${id}-code-title`}>
          <h3 id={`${id}-code-title`} ref={panel} tabIndex={-1}>{guardian ? 'Comprueba quién es y léele el correo en voz alta' : 'Léele el correo en voz alta'}</h3>
          <p className="pa-email ps-break">{account.email}</p>
          <p>Con este correo {guardian ? 'verá la información del paciente' : 'verá su información'} en el portal. Si no es el suyo, no sigas.</p>
          {account.codeExpiresAt && <p>El código que tiene sin usar dejará de valer.</p>}
          <p>Avisaremos en la aplicación a los demás profesionales que atienden al paciente, si los hay.</p>
          {alert}
          <div className="pa-actions">
            <button type="button" className="button" disabled={busy} onClick={() => void finish(onIssue(account))}>{busy ? 'Un momento…' : 'Es correcto, mostrar código'}</button>
            {account.canChangeEmail && <button type="button" className="button secondary" disabled={busy} onClick={() => open('email')}>Cambiar correo</button>}
            <button type="button" className="bk-link-button" onClick={back}>Volver</button>
          </div>
        </div>
      )}

      {view === 'email' && (
        <form className="ps-confirm pa-form" onSubmit={saveEmail} aria-labelledby={`${id}-email-title`}>
          <h3 id={`${id}-email-title`} ref={panel} tabIndex={-1}>{released ? 'Poner un correo' : 'Cambiar el correo'}</h3>
          {account.used && account.status === 'ACTIVE' && <p>Se cerrará su acceso ahora mismo, también donde tenga la sesión abierta. Para volver a entrar necesitará un código. No se borra nada.</p>}
          {account.codeExpiresAt && <p>El código que tiene sin usar dejará de valer.</p>}
          <p>Avisaremos en la aplicación a los demás profesionales que atienden al paciente, si los hay.</p>
          <label className="field">Correo nuevo<input type="email" value={email} onChange={(event) => setEmail(event.target.value)} required autoComplete="off" /></label>
          {alert}
          <div className="pa-actions">
            <button type="submit" className="button" disabled={busy}>{busy ? 'Guardando…' : account.used && account.status === 'ACTIVE' ? 'Cambiar y cerrar su acceso' : 'Guardar correo'}</button>
            <button type="button" className="bk-link-button" onClick={back}>Volver</button>
          </div>
        </form>
      )}
    </li>
  );
}
