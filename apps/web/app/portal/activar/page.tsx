'use client';

import Link from 'next/link';
import { type FormEvent, type ReactNode, useEffect, useId, useRef, useState } from 'react';
import type { PortalActivationInfoContract } from '@asepsico/contracts';
import NoticeText from '@/components/NoticeText';
import { activatePortalAccount, isSameDevice, PORTAL_SIGNUP_NOTICE_VERSIONS, portalActivationInfo, PREPARED_NOTICE_VERSION, PublicRequestError, takeTokenFromLocation } from '@/lib/portal-signup';
import { DRAFT_NOTICE, EMERGENCY_TEXT, EMERGENCY_TITLE, LAYER1, PORTAL_TERMS_LABEL, PORTAL_TERMS_LABEL_BEFORE, PORTAL_TERMS_LINK, PREPARED_LAYER1, PRIVACY_ACK_LABEL } from '@/lib/portal-signup-texts';

type Step = 'loading' | 'no-token' | 'load-error' | 'invalid' | 'guardian-unavailable' | 'maybe-done' | 'email' | 'wrong-email' | 'notices' | 'notices-unavailable' | 'password' | 'done';

/** Misma política que el cambio de contraseña: 12 a 128 caracteres con mayúscula, minúscula y número. */
function passwordProblem(password: string): string | null {
  if (password.length < 12) return 'La contraseña debe tener al menos 12 caracteres.';
  if (password.length > 128) return 'La contraseña no puede pasar de 128 caracteres.';
  if (!/[a-z]/.test(password) || !/[A-Z]/.test(password) || !/\d/.test(password)) return 'La contraseña debe incluir una mayúscula, una minúscula y un número.';
  return null;
}

/** Usado, caducado y anulado no se distinguen. Lo de los tutores sí: pedir otro código no lo arregla. */
function deadEnd(err: unknown): Step | null {
  if (!(err instanceof PublicRequestError)) return null;
  if (err.code === 'PORTAL_ACTIVATION_INVALID') return 'invalid';
  return err.code === 'PORTAL_GUARDIAN_NOT_AVAILABLE' ? 'guardian-unavailable' : null;
}

/** Tras el correo: los textos, si no constan. Solo se aceptan los que se ven aquí y que son para el paciente. */
function afterEmail({ notices, accessorType }: PortalActivationInfoContract): Step {
  if (!notices) return 'password';
  const known = [PREPARED_NOTICE_VERSION, PORTAL_SIGNUP_NOTICE_VERSIONS.privacyNotice].includes(notices.privacyNoticeVersion) && notices.portalTermsVersion === PORTAL_SIGNUP_NOTICE_VERSIONS.portalTerms;
  return known && accessorType === 'PATIENT' ? 'notices' : 'notices-unavailable';
}

/**
 * El paciente (o su tutor) elige su contraseña con el código que le ha enseñado su profesional: comprueba
 * el correo, lee los textos si no constan y la escribe. En el equipo de la consulta (`equipo=consulta`)
 * pide no guardarla y al terminar no ofrece entrar.
 */
export default function PortalActivationPage() {
  const id = useId();
  const [step, setStep] = useState<Step>('loading');
  const [token, setToken] = useState<string | null>(null);
  const [shared, setShared] = useState(false);
  const [info, setInfo] = useState<PortalActivationInfoContract | null>(null);
  const [privacyAck, setPrivacyAck] = useState(false);
  const [termsAccepted, setTermsAccepted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const headingRef = useRef<HTMLHeadingElement>(null);
  /** Un intento se quedó sin respuesta: puede que la contraseña ya esté guardada. */
  const unanswered = useRef(false);
  /** El código que se está usando: si se escribe otro, lo que conteste la API sobre el anterior no cuenta. */
  const current = useRef<string | null>(null);

  async function loadInfo(value: string) {
    setError('');
    try {
      const loaded = await portalActivationInfo(value);
      if (current.current !== value) return;
      setInfo(loaded);
      setStep('email');
    } catch (err) {
      if (current.current !== value) return;
      const end = deadEnd(err);
      if (!end) setError(err instanceof PublicRequestError && (err.status === 0 || err.status === 429) ? err.message : 'Ha fallado algo por nuestra parte. Vuelve a intentarlo.');
      setStep(end ?? 'load-error');
    }
  }

  useEffect(() => {
    function read() {
      // El equipo de la consulta lo sigue siendo aunque el código siguiente se escriba a mano.
      const here = isSameDevice(window.location.hash);
      setShared((before) => before || here);
      // El código sale de la URL en cuanto se lee: si la red falla o se abandona, no queda en el historial.
      const value = takeTokenFromLocation(window);
      current.current = value;
      unanswered.current = false;
      setToken(value); setInfo(null); setPrivacyAck(false); setTermsAccepted(false); setBusy(false); setError('');
      setStep(value ? 'loading' : 'no-token');
      if (value) void loadInfo(value);
    }
    read();
    // Otro código escrito en la misma pestaña no recarga la página: solo cambia el fragmento.
    const onHash = () => { if (window.location.hash) read(); };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  useEffect(() => { if (step !== 'loading') headingRef.current?.focus(); }, [step]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!token || !info || busy) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    const password = String(data.get('password') ?? '');
    setError('');
    const problem = passwordProblem(password);
    if (problem) { setError(problem); return; }
    if (password !== String(data.get('repeat') ?? '')) { setError('Las dos contraseñas no coinciden.'); return; }
    setBusy(true);
    try {
      await activatePortalAccount({ token, password, ...(info.notices ? { privacyNoticeAcknowledged: true as const, portalTermsAccepted: true as const, ...info.notices } : {}) });
      if (current.current !== token) return;
      form.reset();
      setToken(null);
      setStep('done');
    } catch (err) {
      if (current.current !== token) return;
      const end = deadEnd(err);
      if (end) {
        setStep(end === 'invalid' && unanswered.current ? 'maybe-done' : end);
      } else if (err instanceof PublicRequestError && err.code === 'PORTAL_NOTICES_REQUIRED') {
        // Los textos han cambiado mientras tanto: se empieza otra vez con los de ahora. El código sigue valiendo.
        setPrivacyAck(false); setTermsAccepted(false);
        await loadInfo(token);
      } else {
        const status = err instanceof PublicRequestError ? err.status : 0;
        if (status === 0 || status >= 500) unanswered.current = true;
        setError(status === 429 ? (err as Error).message : unanswered.current ? 'No hemos podido confirmar que se haya guardado. Revisa la conexión y vuelve a pulsar el botón.' : 'No se ha podido guardar. Revisa la contraseña y vuelve a intentarlo.');
      }
    } finally {
      if (current.current === token) setBusy(false);
    }
  }

  const ready = privacyAck && termsAccepted;
  /** La cuenta la preparó la consulta; si no, vino del alta por QR y se enseña esa información. */
  const prepared = info?.notices?.privacyNoticeVersion === PREPARED_NOTICE_VERSION;
  const title = (text: ReactNode) => <h1 id={`${id}-title`} className="ps-public-title" ref={headingRef} tabIndex={-1}>{text}</h1>;

  return (
    <main className="portal-login ps-public">
      <section aria-labelledby={step === 'loading' ? undefined : `${id}-title`} aria-label={step === 'loading' ? 'Portal de pacientes' : undefined}>
        <span className="eyebrow">Portal de pacientes</span>
        {shared && ['email', 'notices', 'password'].includes(step) && (
          <p className="ps-draft" role="note">Estás en el equipo de tu consulta y tu profesional se queda contigo. Que nadie vea lo que escribes y, si el navegador te ofrece guardar la contraseña, di que no.</p>
        )}

        {step === 'loading' && <p role="status">Comprobando el código…</p>}

        {step === 'no-token' && <>{title('Este enlace no está completo')}<p>Vuelve a escanear el código que te enseña tu profesional.</p></>}

        {step === 'invalid' && <>{title('Este código ya no es válido')}<p>Pide otro a tu consulta. Cada código sirve una sola vez y caduca en una hora.</p></>}

        {step === 'guardian-unavailable' && <>{title('Las cuentas de tutor todavía no están disponibles')}<p>Pregunta a tu consulta cuándo podrás activar la tuya.</p></>}

        {step === 'maybe-done' && <>
          {title('Puede que tu contraseña ya esté guardada')}
          <p>El primer intento se quedó sin respuesta y el código ya no se puede usar. {shared ? 'Prueba a entrar desde tu dispositivo con la contraseña que has elegido.' : 'Prueba a entrar con la contraseña que has elegido.'} Si no funciona, pide otro código a tu consulta.</p>
          {!shared && <Link className="button primary ps-block" href="/portal/login">Entrar en el portal</Link>}
        </>}

        {step === 'load-error' && <>
          {title('No hemos podido abrir el código')}
          <p role="alert">{error}</p>
          <button type="button" className="button primary ps-block" onClick={() => { setStep('loading'); if (token) void loadInfo(token); }}>Reintentar</button>
        </>}

        {step === 'email' && info && <>
          {title('¿Es este tu correo?')}
          <p>{info.accessorType === 'GUARDIAN' ? 'Con él entrarás en el portal como tutor.' : 'Con él entrarás en tu portal.'}</p>
          <p className="pa-email ps-break">{info.email}</p>
          <div className="pa-stack">
            <button type="button" className="button primary" onClick={() => setStep(afterEmail(info))}>Sí, es mi correo</button>
            <button type="button" className="button secondary" onClick={() => setStep('wrong-email')}>No es mi correo</button>
          </div>
        </>}

        {step === 'wrong-email' && <>
          {title('No sigas con este código')}
          <p>Dile a tu profesional cuál es tu correo. Lo corregirá y te enseñará un código nuevo.</p>
          <button type="button" className="button secondary ps-block" onClick={() => setStep('email')}>Volver a mirar el correo</button>
        </>}

        {step === 'notices-unavailable' && <>
          {title('Ahora no se puede terminar')}
          <p>No podemos enseñarte los textos que tienes que leer antes de entrar. Avisa a tu consulta: tu código no se ha gastado.</p>
        </>}

        {step === 'notices' && info && <>
          <p className="ps-draft" role="note">{DRAFT_NOTICE}</p>
          {title(prepared ? <NoticeText text={PREPARED_LAYER1.title} /> : 'Antes de elegir tu contraseña')}
          {prepared && <p><NoticeText text={PREPARED_LAYER1.intro} /><strong className="ps-break">{info.email}</strong>.{PREPARED_LAYER1.introEnd}</p>}
          <form className="ps-public-form" onSubmit={(event) => { event.preventDefault(); if (ready) setStep('password'); }}>
            <div className="ps-notice" aria-labelledby={`${id}-notice-title`} role="region">
              <h2 id={`${id}-notice-title`}>{LAYER1.heading}</h2>
              <dl>{(prepared ? PREPARED_LAYER1 : LAYER1).items.map((item) => <div key={item.term}><dt>{item.term}</dt><dd><NoticeText text={item.text} /></dd></div>)}</dl>
              <a className="ps-notice-link" href={prepared ? '/portal/activar/informacion' : '/portal/alta/informacion'} target="_blank" rel="noopener noreferrer">{LAYER1.fullInfoLink}<span className="sr-only"> (se abre en otra pestaña)</span></a>
            </div>
            <p className="ps-emergency" role="note"><strong>{EMERGENCY_TITLE}</strong> {EMERGENCY_TEXT}</p>
            <label className="ps-check">
              <input type="checkbox" checked={privacyAck} onChange={(event) => setPrivacyAck(event.target.checked)} />
              <span>{PRIVACY_ACK_LABEL}</span>
            </label>
            <div className="ps-check">
              <input id={`${id}-terms`} type="checkbox" aria-label={PORTAL_TERMS_LABEL} checked={termsAccepted} onChange={(event) => setTermsAccepted(event.target.checked)} />
              <span>
                <label htmlFor={`${id}-terms`}>{PORTAL_TERMS_LABEL_BEFORE}</label>
                <a href="/portal/alta/normas" target="_blank" rel="noopener noreferrer">{PORTAL_TERMS_LINK}<span className="sr-only"> (se abre en otra pestaña)</span></a>.
              </span>
            </div>
            <button className="button primary" type="submit" disabled={!ready} aria-describedby={ready ? undefined : `${id}-notices-hint`}>Continuar</button>
            {!ready && <small id={`${id}-notices-hint`} className="ps-submit-hint">Marca las dos casillas para continuar.</small>}
          </form>
        </>}

        {step === 'password' && info && <>
          {title(info.isReset ? 'Elige una contraseña nueva' : 'Elige tu contraseña')}
          <p>Solo tú la conocerás. Entrarás con <strong className="ps-break">{info.email}</strong>.{info.isReset ? ' La anterior vale hasta que guardes esta; entonces se cerrarán todas las sesiones que tengas abiertas.' : ''}</p>
          <form onSubmit={submit} autoComplete={shared ? 'off' : undefined}>
            {/* Para que el gestor de contraseñas la guarde con su correo; en el equipo de la consulta, no. */}
            {!shared && <input className="sr-only" type="email" name="username" autoComplete="username" value={info.email} readOnly tabIndex={-1} aria-hidden={true} />}
            <label>
              Contraseña nueva
              <input name="password" type="password" autoComplete={shared ? 'off' : 'new-password'} required minLength={12} aria-describedby={`${id}-rule`} />
              <small id={`${id}-rule`}>Al menos 12 caracteres, con una mayúscula, una minúscula y un número.</small>
            </label>
            <label>Repite la contraseña<input name="repeat" type="password" autoComplete={shared ? 'off' : 'new-password'} required minLength={12} /></label>
            {error && <div className="agenda-error" role="alert">{error}</div>}
            <button className="button primary" type="submit" disabled={busy}>{busy ? 'Guardando…' : 'Guardar contraseña'}</button>
          </form>
          <small>{EMERGENCY_TITLE} {EMERGENCY_TEXT}</small>
        </>}

        {step === 'done' && (
          <div className="ps-result">
            {title('Cuenta lista')}
            {shared
              ? <p>Ya puedes entrar desde tu dispositivo, con tu correo y la contraseña que acabas de elegir. Aquí no queda ninguna sesión abierta: devuelve el equipo a tu profesional.</p>
              : <>
                <p>Ya puedes entrar en tu portal con tu correo y la contraseña que acabas de elegir.</p>
                <Link className="button primary ps-block" href="/portal/login">Entrar en el portal</Link>
              </>}
          </div>
        )}
      </section>
    </main>
  );
}
