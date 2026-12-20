'use client';

import Link from 'next/link';
import { useEffect, useId, useState } from 'react';
import type { SamplePortalAccessContract } from '@asepsico/contracts';
import Icon from '@/components/Icon';
import { SamplePortalCredentials } from '@/components/SampleDataSection';
import {
  FirstStepKey,
  firstStepsDone,
  FirstStepsState,
  portalAccessErrorMessage,
  requestSamplePortalAccess,
  SAMPLE_NOTICE_NO_REAL_DATA,
} from '@/lib/sample-data';

/*
 * E1 · «Tres cosas para probar» (arreglo 2, revisión Argos 20/12). Solo se pinta si el servidor
 * devuelve visible=true (OWNER, entorno de prueba, datos de ejemplo cargados y sin borrar).
 *
 * - No trae contenido clínico: textos fijos y enlaces que pasan por los guards de siempre.
 * - El portal reutiliza POST /sample-data/portal-access sin cambiar sus protecciones. La contraseña
 *   temporal vive solo en el estado local de esta tarjeta y se olvida al ocultarla, al salir de la
 *   pantalla o si el navegador descarta la página. El QR lleva SOLO la URL fija del portal.
 */

// [CLIO] Textos nuevos de la tarjeta: ver Orquestador/producto/PENDIENTE-CLIO-tres-cosas-para-probar.md
export const FIRST_STEPS_TEXT = {
  eyebrow: 'ESPACIO DE PRUEBA',
  title: 'Tres cosas para probar',
  intro: 'Con los pacientes inventados de tu espacio, en un par de minutos.',
  agenda: {
    title: 'Mueve una cita en la agenda',
    // Frase de la lista de afirmaciones (vídeo demo, 18/12).
    detail: 'Si alguien te pide otro día, abres la cita, cambias la fecha o la hora y guardas.',
    action: 'Abrir la agenda',
  },
  taskReview: {
    title: 'Revisa la tarea que te ha entregado un paciente',
    detail: 'Dala por buena o pide cambios, y mira cómo queda en su ficha.',
    action: 'Ver la tarea entregada',
  },
  portal: {
    title: 'Abre el portal en tu móvil',
    // Frase ya en la pantalla «Datos de ejemplo».
    detail: 'Ábrelo en tu móvil para verlo como lo verá tu paciente.',
    action: 'Ver el portal como paciente',
    busy: 'Generando acceso…',
  },
  done: 'Hecho',
} as const;

const ORDER: FirstStepKey[] = ['agenda', 'taskReview', 'portal'];

type Props = {
  state: NonNullable<FirstStepsState>;
  /** Destino del paso 2: las tareas entregadas de un paciente, dentro de su ficha. */
  taskReviewHref: string;
  /** Tras generar el acceso al portal: la página marca el paso como hecho. */
  onPortalIssued?: () => void;
};

export default function FirstStepsCard({ state, taskReviewHref, onPortalIssued }: Props) {
  const id = useId();
  const [access, setAccess] = useState<SamplePortalAccessContract | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [copyStatus, setCopyStatus] = useState('');

  useEffect(() => {
    const forget = () => { setAccess(null); setCopyStatus(''); };
    window.addEventListener('pagehide', forget);
    return () => {
      window.removeEventListener('pagehide', forget);
      forget();
    };
  }, []);

  const done = firstStepsDone(state);

  async function showPortalAccess() {
    setBusy(true); setError(''); setCopyStatus(''); setAccess(null);
    try {
      setAccess(await requestSamplePortalAccess());
      onPortalIssued?.();
    } catch (err) {
      setError(portalAccessErrorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function copy(field: 'email' | 'password') {
    if (!access) return;
    try {
      await navigator.clipboard.writeText(field === 'email' ? access.email : access.temporaryPassword);
      setCopyStatus(field === 'email' ? 'Email copiado.' : 'Contraseña copiada.');
    } catch {
      setCopyStatus('No se ha podido copiar. Selecciónalo y cópialo a mano.');
    }
  }

  function action(key: FirstStepKey) {
    if (key === 'agenda') {
      return <Link href="/agenda" className="small-secondary">{FIRST_STEPS_TEXT.agenda.action}<Icon name="chevronRight" size={14} /></Link>;
    }
    if (key === 'taskReview') {
      return <Link href={taskReviewHref} className="small-secondary">{FIRST_STEPS_TEXT.taskReview.action}<Icon name="chevronRight" size={14} /></Link>;
    }
    if (access) return null;
    return (
      <button type="button" className="small-primary" disabled={busy} onClick={() => void showPortalAccess()}>
        <Icon name="qr" size={14} />{busy ? FIRST_STEPS_TEXT.portal.busy : FIRST_STEPS_TEXT.portal.action}
      </button>
    );
  }

  return (
    <section className="dashboard-card first-steps-card" aria-labelledby={`${id}-title`}>
      <div className="first-steps-head">
        <div>
          <p className="eyebrow">{FIRST_STEPS_TEXT.eyebrow}</p>
          <h2 id={`${id}-title`}>{FIRST_STEPS_TEXT.title}</h2>
          <p className="first-steps-intro">{FIRST_STEPS_TEXT.intro}</p>
        </div>
        <div className="first-steps-progress-wrap">
          <div className="onboarding-progress" aria-hidden="true"><span style={{ width: `${(done / ORDER.length) * 100}%` }} /></div>
          <small>{done} de {ORDER.length} hechas</small>
        </div>
      </div>

      {/* Revisión Argos 20/12, punto 6: el aviso se mantiene visible en la tarjeta. */}
      <p className="first-steps-warning" role="note"><Icon name="info" size={16} />{SAMPLE_NOTICE_NO_REAL_DATA}</p>

      <ol className="first-steps-list">
        {ORDER.map((key, index) => {
          const isDone = state.steps[key];
          const text = FIRST_STEPS_TEXT[key];
          return (
            <li key={key} className={isDone ? 'done' : ''}>
              <span className="first-steps-mark" aria-hidden="true">{isDone ? <Icon name="check" size={14} /> : index + 1}</span>
              <div className="first-steps-copy">
                <strong>{text.title}{isDone && <span className="ui-chip chip-green first-steps-chip">{FIRST_STEPS_TEXT.done}</span>}</strong>
                <span>{text.detail}</span>
                {key === 'portal' && error && <span className="agenda-error" role="alert">{error}</span>}
              </div>
              <div className="first-steps-action">{action(key)}</div>
              {key === 'portal' && access && (
                <div className="first-steps-portal">
                  <SamplePortalCredentials
                    access={access}
                    // Sin la URL fija del servidor no hay QR; el enlace al portal sigue ahí.
                    portalUrl={state.portalUrl ?? ''}
                    copyStatus={copyStatus}
                    onCopy={(field) => void copy(field)}
                    onHide={() => { setAccess(null); setCopyStatus(''); }}
                  />
                </div>
              )}
            </li>
          );
        })}
      </ol>
    </section>
  );
}
