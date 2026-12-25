'use client';
import { useEffect, useRef, useState } from 'react';
import { logout } from '../lib/api';
import { invalidateViewer } from '../lib/clinical';
import { invalidateTermsStatus } from '../lib/legal';
import { invalidatePlatformAdmin } from '../lib/platform-waitlist';
import { announceLogout, hidePage } from '../lib/session-owner';

/** Sin respuesta en este tiempo se avisa. Repetir el cierre no hace daño aunque el primero llegara. */
export const LOGOUT_TIMEOUT_MS = 10_000;

type Step = 'open' | 'closing' | 'offline' | 'failed' | 'closed';

const FAILED = 'No se ha podido cerrar la sesión. Vuelve a intentarlo.';
const TEXT: Record<Exclude<Step, 'open'>, { title: string; body: string }> = {
  closing: { title: 'Cerrando sesión…', body: 'Espera un momento antes de dejar el dispositivo.' },
  offline: { title: FAILED, body: 'No hay conexión con AsePsico y puede que tu sesión siga abierta en este dispositivo. Comprueba la conexión antes de reintentar.' },
  failed: { title: FAILED, body: 'Ha habido un problema en AsePsico y tu sesión sigue abierta en este dispositivo.' },
  closed: { title: 'Sesión cerrada', body: 'Ya puedes dejar este dispositivo.' },
};

/**
 * «Cerrar sesión». `close` debe lanzar si la API no la ha cerrado; `leave` solo se llama cuando sí. Desde que
 * se pulsa se ocultan los datos, y si falla se dice: nada de ir a la entrada como si se hubiera cerrado.
 */
export function useLogout(close: () => Promise<void>, leave: (stay: () => void) => void, next = 'Ir al inicio de sesión') {
  const [step, setStep] = useState<Step>('open');
  const running = useRef(false);
  const goLogin = () => leave(() => setStep('open'));
  async function start() {
    if (running.current) return;
    running.current = true;
    setStep('closing');
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const silence = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new TypeError('Sin respuesta')), LOGOUT_TIMEOUT_MS); });
      await Promise.race([close(), silence]);
    } catch (error) {
      setStep(error instanceof TypeError ? 'offline' : 'failed'); // `fetch` lanza TypeError si no hay conexión
      return;
    } finally {
      clearTimeout(timer);
      running.current = false;
    }
    setStep('closed');
    goLogin();
  }
  return { start, notice: step === 'open' ? null : <LogoutNotice step={step} retry={start} goLogin={goLogin} next={next} /> };
}

function LogoutNotice({ step, retry, goLogin, next }: { step: Exclude<Step, 'open'>; retry: () => void; goLogin: () => void; next: string }) {
  const card = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    document.documentElement.classList.add('logout-pending');
    return () => document.documentElement.classList.remove('logout-pending');
  }, []);
  useEffect(() => { (button.current ?? card.current)?.focus(); }, [step]);
  return (
    <div className="logout-notice" role="alertdialog" aria-modal="true" aria-labelledby="logout-notice-title" aria-describedby="logout-notice-text">
      <div className="logout-notice-card" ref={card} tabIndex={-1}>
        <h1 id="logout-notice-title">{TEXT[step].title}</h1>
        <p id="logout-notice-text">{TEXT[step].body}</p>
        {step !== 'closing' && (
          <button ref={button} type="button" className="button" onClick={step === 'closed' ? goLogin : retry}>
            {step === 'closed' ? next : 'Reintentar'}
          </button>
        )}
      </div>
    </div>
  );
}

/**
 * El cierre del área profesional (barra lateral y condiciones nuevas).
 *
 * OJO: si se cancela «¿Salir sin guardar?», la pantalla vuelve a verse con la sesión ya cerrada. Hoy solo
 * pregunta Disponibilidad, que no tiene datos de pacientes. Si una pantalla con datos de pacientes añade el
 * aviso de cambios sin guardar, hay que preguntar ANTES de cerrar y no volver a mostrar nada después.
 *
 * `go` cambia a dónde se va, siempre con la sesión ya cerrada. `before` se hace antes de cerrarla: si lanza,
 * no se cierra ni se va a ningún sitio.
 */
export function useStaffLogout(go = () => { window.location.href = '/login'; }, next?: string, before?: () => Promise<void>) {
  return useLogout(async () => { await before?.(); await logout(); }, (stay) => {
    announceLogout();
    invalidateViewer();
    invalidateTermsStatus();
    invalidatePlatformAdmin();
    // El navegador guarda la página como está: que no guarde datos a la vista.
    window.addEventListener('pagehide', hidePage, { once: true });
    // Una pantalla con cambios pregunta «¿Salir sin guardar?». Si se cancela, vuelve a verse lo escrito: los
    // relojes se paran durante la pregunta, así que esto solo llega a ejecutarse si se queda.
    window.addEventListener('beforeunload', (event) => { if (event.defaultPrevented) setTimeout(stay, 500); }, { once: true });
    go();
  }, next);
}
