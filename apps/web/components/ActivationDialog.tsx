'use client';

import Link from 'next/link';
import { useEffect, useId, useRef, useState } from 'react';
import type { PortalActivationCodeResult } from '@asepsico/contracts';
import ActivationHandoff from './ActivationHandoff';
import { useStaffLogout } from './useLogout';
import { isAccountChanged, issueActivationCode, portalAccountError } from '@/lib/portal-accounts';
import { sameDeviceUrl } from '@/lib/portal-signup';
import { logoutPortal } from '@/lib/portal-logout';
import { patientHref } from '@/lib/routes';
import { announceLogout } from '@/lib/session-owner';

/** Código recién dado. Solo vive en memoria mientras la ventana está abierta. */
export type IssuedCode = Pick<PortalActivationCodeResult, 'portalAccountId' | 'activation'> & Partial<Pick<PortalActivationCodeResult, 'purpose'>> & {
  patientId: string;
  /** Correo comprobado con el paciente: se vuelve a mandar al pedir otro código. */
  email: string;
};

type Props = {
  /** null = cerrado. */
  code: IssuedCode | null;
  /** Nombre de la persona (dato administrativo) para el título. */
  personName?: string;
  /** Texto de contexto sobre el título (p. ej. "Paciente nuevo creado"). */
  context?: string;
  /** Muestra el enlace a la ficha (desde la bandeja de altas). */
  linkToRecord?: boolean;
  onClose: () => void;
};

/**
 * Ventana con el código para que el paciente elija su contraseña. Se muestra una sola vez: si caduca o se
 * cierra, se da otro y el anterior deja de valer. «Abrir en este equipo» cierra ANTES la sesión del
 * profesional y la del portal que hubiera; si no se confirma el cierre, no se abre nada.
 */
export default function ActivationDialog({ code, personName, context, linkToRecord, onClose }: Props) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const confirmRef = useRef<HTMLHeadingElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const [origin, setOrigin] = useState('');
  const [renewed, setRenewed] = useState<IssuedCode | null>(null);
  const [expired, setExpired] = useState(false);
  /** La cuenta cambió: el código de la pantalla ya no vale y el correo se comprueba de nuevo en la ficha. */
  const [changed, setChanged] = useState(false);
  const [handingOver, setHandingOver] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const id = useId();

  const shown = code && renewed?.portalAccountId === code.portalAccountId ? renewed : code;
  const staffLogout = useStaffLogout(() => {
    // `replace`: la ficha no se queda en el botón «Atrás» del equipo que usa el paciente.
    if (shown) window.location.replace(sameDeviceUrl(window.location.origin, shown.activation.token));
  }, 'Continuar', async () => {
    // Otro paciente pudo entrar en su portal en este equipo y no cerrar.
    await logoutPortal();
    announceLogout('portal');
  });
  const leaving = staffLogout.notice !== null;

  useEffect(() => setOrigin(window.location.origin), []);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (code && !dialog.open) {
      returnFocusRef.current = document.activeElement as HTMLElement | null;
      setRenewed(null); setHandingOver(false); setChanged(false); setError('');
      dialog.showModal();
      requestAnimationFrame(() => headingRef.current?.focus());
    } else if (!code && dialog.open) {
      dialog.close();
    }
  }, [code]);

  const expiresAt = shown?.activation.expiresAt;
  useEffect(() => {
    if (!expiresAt) return;
    const left = new Date(expiresAt).getTime() - Date.now();
    setExpired(left <= 0);
    if (left <= 0) return;
    const timer = setTimeout(() => { setExpired(true); setHandingOver(false); }, left);
    return () => clearTimeout(timer);
  }, [expiresAt]);

  useEffect(() => { if (handingOver) confirmRef.current?.focus(); }, [handingOver]);

  function handleClosed() {
    if (leaving) { dialogRef.current?.showModal(); return; } // cerrando la sesión: el aviso no se puede quitar de en medio
    onClose();
    setRenewed(null);
    const target = returnFocusRef.current;
    returnFocusRef.current = null;
    if (target && document.contains(target)) target.focus();
  }

  async function another() {
    if (!shown || busy) return;
    setBusy(true); setError('');
    try {
      const result = await issueActivationCode(shown.patientId, shown.portalAccountId, { email: shown.email });
      setRenewed({ ...result, patientId: shown.patientId, email: shown.email });
    } catch (err) {
      setChanged(isAccountChanged(err));
      setError(portalAccountError(err, 'No se ha podido dar otro código. Vuelve a intentarlo.'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <dialog ref={dialogRef} className="agenda-modal ps-dialog ps-dialog-wide" aria-labelledby={`${id}-title`} onClose={handleClosed} onCancel={(event) => { if (leaving) event.preventDefault(); }}>
      {/* Dentro del diálogo: con showModal() lo de fuera no se puede pulsar. */}
      {staffLogout.notice}
      {shown && origin && (
        <>
          <div className="agenda-modal-header">
            <div>
              {context && <p className="ps-dialog-kicker">{context}</p>}
              <h2 id={`${id}-title`} ref={headingRef} tabIndex={-1}>{personName ? `Código para ${personName}` : 'Código del portal'}</h2>
            </div>
            <button type="button" aria-label="Cerrar" onClick={() => dialogRef.current?.close()}>×</button>
          </div>

          {!changed && <p className="pa-dialog-email">Entrará con <strong className="ps-break">{shown.email}</strong></p>}
          {changed ? null : expired ? (
            <p className="ps-confirm" role="status">Este código ha caducado. Muestra otro para que pueda elegir su contraseña.</p>
          ) : handingOver ? (
            <div className="ps-confirm" role="group" aria-labelledby={`${id}-here`}>
              <h3 id={`${id}-here`} ref={confirmRef} tabIndex={-1}>Que lo haga en este equipo</h3>
              <ul className="ps-warning-list">
                <li>Antes se cerrará tu sesión de AsePsico, también en otras pestañas, y la del portal si alguien la dejó abierta aquí.</li>
                <li>Quédate delante mientras elige su contraseña, sin mirar lo que escribe.</li>
                <li>Si el navegador ofrece guardar la contraseña, que diga que no.</li>
              </ul>
            </div>
          ) : (
            <ActivationHandoff activation={shown.activation} origin={origin} isReset={shown.purpose === 'RESET'} />
          )}

          {error && <p className="agenda-error reason-dialog-error" role="alert">{error}</p>}
          {!handingOver && !changed && <p className="ps-dialog-foot">Al cerrar, el código no se vuelve a ver. Puedes dar otro cuando quieras: el anterior deja de valer.</p>}

          <div className="agenda-modal-actions pa-dialog-actions">
            {handingOver ? (
              <>
                <button type="button" className="button secondary" onClick={() => setHandingOver(false)}>Volver al código</button>
                <button type="button" className="button" onClick={() => void staffLogout.start()}>Cerrar mi sesión y abrir</button>
              </>
            ) : (
              <>
                {linkToRecord && <Link className="button secondary" href={patientHref(shown.patientId, 'portal')}>Ver su acceso al portal</Link>}
                {!expired && !changed && <button type="button" className="button secondary" disabled={busy} onClick={() => setHandingOver(true)}>Abrir en este equipo</button>}
                {!changed && <button type="button" className={expired ? 'button' : 'button secondary'} disabled={busy} onClick={() => void another()}>{busy ? 'Un momento…' : 'Mostrar otro código'}</button>}
                <button type="button" className={expired && !changed ? 'button secondary' : 'button'} onClick={() => dialogRef.current?.close()}>{changed ? 'Cerrar' : 'Hecho'}</button>
              </>
            )}
          </div>
        </>
      )}
    </dialog>
  );
}
