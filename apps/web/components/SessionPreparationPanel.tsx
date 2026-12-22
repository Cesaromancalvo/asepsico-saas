'use client';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import type { SessionPreparation } from '@asepsico/contracts';
import { patientMessagesHref, patientTaskHref, processHref, sessionHref } from '../lib/routes';
import {
  fetchSessionPreparation, formatDay, isEmptyPreparation, preparationProblem, PREPARATION_PROCESS_LABEL, taskStatusLabel, unreadLabel,
  type PreparationProblem,
} from '../lib/session-preparation';
import Icon, { EmptyState, type IconName } from './Icon';

function Block({ id, icon, title, shape = '', children }: { id: string; icon: IconName; title: string; shape?: '' | 'is-wide' | 'is-tall'; children: ReactNode }) {
  return (
    <section className={`sp-block ${shape}`.trim()} aria-labelledby={`sp-${id}`}>
      <h3 id={`sp-${id}`}><Icon name={icon} size={18} />{title}</h3>
      {children}
    </section>
  );
}

/**
 * Lo que devuelve la API, tal cual y sin interpretarlo. Un apartado que llega a `null` no es de esta
 * persona (proceso en pausa o cerrado) y NO se pinta: no se insinúa que exista. Vacío ([]) sí se dice.
 */
export function PreparationContent({ data }: { data: SessionPreparation }) {
  const { lastNote, process, therapyGoals, tasks, scales, unreadMessages } = data;
  const patientId = data.session.patient.id;

  return (
    <>
      {data.readOnly && (
        <div className="e1-notice" role="note">
          <div>
            <strong>Solo lectura</strong>
            <p>Tu proceso con este paciente {process?.status === 'PAUSED' ? 'está en pausa' : 'ya no está activo'}. Aquí ves solo lo que escribiste tú.</p>
          </div>
        </div>
      )}

      {isEmptyPreparation(data) ? (
        <EmptyState icon="clipboard" title="Todavía no hay nada que repasar">
          {data.readOnly
            ? 'No hay notas ni objetivos tuyos con este paciente.'
            : 'Cuando haya notas, objetivos, tareas entregadas, escalas o mensajes, los verás aquí.'}
        </EmptyState>
      ) : (
        <div className="sp-grid">
          <Block id="nota" icon="file" title="Tu última nota" shape="is-wide">
            {lastNote ? (
              <>
                <p className="sp-date">Cita del {formatDay(lastNote.startsAt)}</p>
                <p className="sp-text">{lastNote.excerpt}{lastNote.truncated && '…'}</p>
                {lastNote.internalSummary && (
                  <><h4>Resumen interno (solo tú)</h4><p className="sp-text">{lastNote.internalSummary}</p></>
                )}
                <Link href={sessionHref(lastNote.sessionId)} className="text-link">{lastNote.truncated ? 'Leer la nota completa' : 'Abrir esa cita'}</Link>
              </>
            ) : <p className="sp-none">Aún no has escrito notas de citas anteriores con este paciente.</p>}
          </Block>

          <Block id="objetivos" icon="trend" title="Proceso y objetivos" shape={tasks ? 'is-tall' : 'is-wide'}>
            {process ? (
              <>
                <p className="sp-process"><strong>{process.title}</strong> <span className={`e1-badge${process.status === 'ACTIVE' ? ' active' : ' readonly'}`}>{PREPARATION_PROCESS_LABEL[process.status]}</span></p>
                {process.goals && <p className="sp-text">{process.goals}</p>}
                {process.internalNotes && <><h4>Notas internas del proceso (solo tú)</h4><p className="sp-text">{process.internalNotes}</p></>}
              </>
            ) : <p className="sp-none">No tienes un proceso con este paciente.</p>}
            {therapyGoals && therapyGoals.length > 0 && (
              <>
                <h4>Objetivos del plan</h4>
                <ul className="sp-list">
                  {therapyGoals.map((goal) => (
                    <li key={goal.id}><span>{goal.title}</span>{goal.targetDate && <small>Para el {formatDay(goal.targetDate)}</small>}</li>
                  ))}
                </ul>
              </>
            )}
            {process && !process.goals && !therapyGoals?.length && <p className="sp-none">Sin objetivos escritos.</p>}
            {process && <Link href={processHref(patientId, process.id)} className="text-link">Ver proceso</Link>}
          </Block>

          {tasks && (
            <Block id="tareas" icon="clipboard" title="Tareas entregadas">
              {tasks.length ? (
                <ul className="sp-list">
                  {tasks.map((task) => (
                    <li key={task.id}>
                      <Link href={patientTaskHref(patientId, task.id)} className="text-link sp-task-link">{task.title}<span className="sr-only">: ver la respuesta</span></Link>
                      <small>{taskStatusLabel(task)}{task.submittedAt && ` · entregada el ${formatDay(task.submittedAt)}`}</small>
                    </li>
                  ))}
                </ul>
              ) : <p className="sp-none">No hay tareas nuevas ni pendientes de revisar.</p>}
            </Block>
          )}

          {scales && (
            <Block id="escalas" icon="trend" title="Últimas escalas">
              {scales.length ? (
                <ul className="sp-list">
                  {scales.map((scale) => (
                    <li key={scale.scaleCode}>
                      <span><strong>{scale.scaleName}: {scale.totalScore ?? 'sin puntuación'}</strong>{scale.severity && ` · ${scale.severity}`}</span>
                      {scale.riskFlag && <span className="ui-chip chip-red">Requiere valoración clínica prioritaria</span>}
                      <small>
                        {formatDay(scale.administeredAt)}
                        {scale.previousTotalScore !== null && ` · Antes: ${scale.previousTotalScore}${scale.previousAdministeredAt ? ` (${formatDay(scale.previousAdministeredAt)})` : ''}`}
                      </small>
                    </li>
                  ))}
                </ul>
              ) : <p className="sp-none">No hay escalas de este paciente.</p>}
            </Block>
          )}

          {unreadMessages !== null && (
            <Block id="mensajes" icon="message" title="Mensajes">
              {unreadMessages > 0
                ? <p><strong>{unreadLabel(unreadMessages)}</strong><br /><Link href={patientMessagesHref(patientId)} className="text-link">Ir a los mensajes</Link></p>
                : <p className="sp-none">No tienes mensajes sin leer de este paciente.</p>}
            </Block>
          )}
        </div>
      )}
    </>
  );
}

export function PreparationProblemView({ problem, onRetry }: { problem: PreparationProblem; onRetry: () => void }) {
  return (
    <div className={`e1-notice ${problem.retry ? 'danger' : 'info'}`} role="alert">
      <div><strong>{problem.title}</strong><p>{problem.text}</p></div>
      {problem.retry && <div className="e1-notice-actions"><button type="button" className="button secondary" onClick={onRetry}>Reintentar</button></div>}
    </div>
  );
}

/** «Preparar la sesión» dentro del detalle de la cita. Los datos solo viven mientras está abierto. */
export default function SessionPreparationPanel({ sessionId, onClose }: { sessionId: string; onClose: () => void }) {
  const [data, setData] = useState<SessionPreparation | null>(null);
  const [problem, setProblem] = useState<PreparationProblem | null>(null);
  const [attempt, setAttempt] = useState(0);
  const titleRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => { titleRef.current?.focus({ preventScroll: true }); }, []);

  useEffect(() => {
    let cancelled = false;
    setProblem(null);
    setData(null);
    fetchSessionPreparation(sessionId)
      .then((value) => { if (!cancelled) setData(value); })
      .catch((err) => { if (!cancelled) setProblem(preparationProblem(err)); });
    return () => { cancelled = true; };
  }, [sessionId, attempt]);

  const retry = useCallback(() => {
    setAttempt((n) => n + 1);
    titleRef.current?.focus({ preventScroll: true });
  }, []);

  return (
    <section className="patient-record-card sp-panel" aria-labelledby="sp-title" aria-busy={!data && !problem}>
      <div className="sp-heading">
        <div>
          <h2 id="sp-title" ref={titleRef} tabIndex={-1}>Preparar la sesión</h2>
          {data && <p>{data.since ? `Lo que ha pasado desde tu última cita, el ${formatDay(data.since)}.` : 'Aún no tienes citas realizadas con este paciente.'}</p>}
        </div>
        <button type="button" className="button secondary" onClick={onClose}>Cerrar<span className="sr-only"> «Preparar la sesión»</span></button>
      </div>
      {problem ? <PreparationProblemView problem={problem} onRetry={retry} />
        : data ? <PreparationContent data={data} />
          : <p role="status" className="sp-loading">Reuniendo lo último de este paciente…</p>}
    </section>
  );
}
