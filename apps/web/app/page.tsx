'use client';

import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import Sidebar from '../components/Sidebar';
import { api } from '../lib/api';
import AdminDayView from '../components/AdminDayView';
import AppointmentChangesCard from '../components/AppointmentChangesCard';
import SampleDataNotice from '../components/SampleDataNotice';
import FirstStepsCard, { FIRST_STEPS_TEXT } from '../components/FirstStepsCard';
import { firstStepsDone, FirstStepsState, loadFirstSteps, redateSampleDataBeforeAgenda } from '../lib/sample-data';
import { fetchIsDemoEnvironment } from '../lib/environment';
import SessionOutcomePrompt from '../components/SessionOutcomePrompt';
import { isOwnSession, outcomeContext, outcomeNotice, shouldAskOutcome } from '../lib/session-outcome';
import Icon from '../components/Icon';
import DayHero from '../components/DayHero';
import DayWaiting from '../components/DayWaiting';
import DayWeek, { WeekState } from '../components/DayWeek';
import { listRequests } from '../lib/booking-client';
import { AttentionItem, countsAsSession, DaySession, fullName, longDay, mayHaveMore, peopleCount, peopleLabel, SUMMARY_LIMIT, sessionsLabel, waitingRows, weekRange, WeekSession } from '../lib/day-view';
import { currentPath, loginHref } from '../lib/login-redirect';
import { invalidateViewer, useViewer, Viewer } from '../lib/clinical';
import { appHref, patientTasksToReviewHref, taskReviewPatientId, tasksToReviewHref, TASKS_TO_REVIEW_PAGE } from '@/lib/routes';
import type { StaffAppointmentRequestContract } from '@asepsico/contracts';

type DashboardData = {
  professional: { firstName: string; lastName: string; role: string };
  summary: { sessionsToday: number; pendingReviews: number; unreadMessages: number; followUps: number };
  sessions: DaySession[];
  attention: AttentionItem[];
  onboarding: {
    step: number;
    completed: boolean;
    dismissed: boolean;
    checklist: Array<{ key: string; label: string; done: boolean; href: string }>;
  };
};

/** Saludo con el nombre de GET /auth/me; sin nombre, sin coma colgando. */
function greetingFor(firstName?: string | null) {
  const name = firstName?.trim();
  return name ? `Buenos días, ${name}` : 'Buenos días';
}

/** La hora, al día sin recargar: «Próxima, en 55 min» y qué citas ya han empezado. */
function useNow(): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 30_000);
    return () => window.clearInterval(timer);
  }, []);
  return now;
}

/** Un número que la API corta en 5: al llegar al tope se dice que puede haber más. */
function Count({ value }: { value: number }) {
  return value >= SUMMARY_LIMIT ? <strong><span aria-hidden="true">{value}+</span><span className="sr-only">{value} o más</span></strong> : <strong>{value}</strong>;
}

/**
 * "Mi jornada". Quien atiende pacientes ve la jornada clínica (GET /dashboard). La recepción
 * (ASSISTANT) y titular/administración sin "atiende pacientes" ven la jornada administrativa, que
 * no llama a /dashboard ni muestra nada clínico.
 */
export default function Home() {
  const viewer = useViewer();

  if (!viewer) {
    return <div className="app-layout"><Sidebar /><main className="dashboard"><section className="dashboard-card dashboard-loading" role="status">Preparando tu jornada…</section></main></div>;
  }

  if (viewer.mfaPending) {
    return (
      <div className="app-layout"><Sidebar /><main className="dashboard"><section className="dashboard-card dashboard-error" role="alert">
        <h1>Activa la verificación en dos pasos</h1>
        <p>Para seguir usando AsePsico tienes que activarla. Necesitarás una app de autenticación en tu móvil.</p>
        <Link href="/settings/security" className="primary-action">Activarla ahora</Link>
      </section></main></div>
    );
  }

  if (!viewer.role) {
    // No se ha podido saber quién eres (fallo de red o de la API): no se adivina la vista.
    return (
      <div className="app-layout"><Sidebar /><main className="dashboard"><section className="dashboard-card dashboard-error" role="alert">
        <h1>No hemos podido preparar tu jornada</h1>
        <p>Comprueba tu conexión y vuelve a intentarlo. Si no has iniciado sesión, entra primero.</p>
        <div className="dashboard-actions">
          <button className="primary-action" onClick={() => { invalidateViewer(); window.location.reload(); }}>Reintentar</button>
          <a className="search-action" href={loginHref(currentPath())}>Iniciar sesión</a>
        </div>
      </section></main></div>
    );
  }

  if (!viewer.isClinician) {
    return <div className="app-layout"><Sidebar /><AdminDayView viewer={viewer} /></div>;
  }

  return <ClinicalHome viewer={viewer} />;
}

function ClinicalHome({ viewer }: { viewer: Viewer }) {
  const [data, setData] = useState<DashboardData | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [outcomeMessage, setOutcomeMessage] = useState('');
  // E1 · «Tres cosas para probar»: null = no se pinta y «Primeros pasos» sigue como siempre.
  const [firstSteps, setFirstSteps] = useState<FirstStepsState>(null);
  // Solicitudes de cita y semana: lecturas aparte. Si fallan, lo dice su tarjeta y el resto sigue.
  const [requests, setRequests] = useState<StaffAppointmentRequestContract[]>([]);
  const [requestsFailed, setRequestsFailed] = useState(false);
  const [week, setWeek] = useState<WeekState>({ state: 'loading' });
  const now = useNow();
  const role = viewer.role;

  async function loadRequests() {
    try {
      setRequests(await listRequests('PENDING', { background: true }));
      setRequestsFailed(false);
    } catch {
      setRequestsFailed(true);
    }
  }

  /** La misma lectura que la agenda: citas de la semana, sin notas. La API ya limita quién ve cuáles. */
  async function loadWeek() {
    const { from, to } = weekRange(new Date());
    try {
      const page = await api<{ data: WeekSession[]; total?: number }>(`/sessions?from=${from.toISOString()}&to=${to.toISOString()}&pageSize=200`, {}, { background: true });
      setWeek({ state: 'ready', sessions: page.data, truncated: (page.total ?? 0) > page.data.length });
    } catch {
      setWeek((current) => (current.state === 'ready' ? current : { state: 'error' }));
    }
  }

  /** Tras cerrar una sesión: recarga sin pantalla de carga (la lista no parpadea ni pierde el scroll). */
  async function refresh() {
    void loadWeek();
    try {
      setData(await api<DashboardData>('/dashboard'));
    } catch {
      /* los datos anteriores siguen siendo válidos; el aviso de éxito ya se ha dado */
    }
  }

  /**
   * E1: solo OWNER en entorno de prueba. Primero POST /sample-data/redate (el servidor decide si
   * mueve las citas de ejemplo al día de entrada) y DESPUÉS se carga la agenda. Para otros roles o
   * fuera del entorno de prueba no se pregunta nada. Un fallo aquí no impide ver la jornada.
   */
  async function prepareSampleSpace(): Promise<boolean> {
    if (role !== 'OWNER') return false;
    if (!(await fetchIsDemoEnvironment())) return false;
    await redateSampleDataBeforeAgenda(role);
    return true;
  }

  async function load() {
    try {
      setLoading(true);
      const sampleSpace = await prepareSampleSpace();
      const [dashboard, steps] = await Promise.all([
        api<DashboardData>('/dashboard'),
        sampleSpace ? loadFirstSteps(role) : Promise.resolve(null),
      ]);
      setData(dashboard);
      void loadRequests();
      void loadWeek();
      setFirstSteps(steps);
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo cargar la jornada');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { void load(); }, []);

  // Al volver a la pestaña (p. ej. tras mover una cita o revisar la tarea), se actualizan los pasos.
  useEffect(() => {
    if (!firstSteps) return;
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return;
      void loadFirstSteps(role).then((value) => { if (value) setFirstSteps(value); });
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [firstSteps, role]);

  const completedOnboarding = useMemo(
    () => data?.onboarding.checklist.filter((item) => item.done).length ?? 0,
    [data],
  );

  async function dismissOnboarding() {
    await api('/dashboard/onboarding', { method: 'PATCH', body: JSON.stringify({ dismissed: true }) });
    setData((current) => current ? { ...current, onboarding: { ...current.onboarding, dismissed: true } } : current);
  }

  if (loading) {
    return <div className="app-layout"><Sidebar /><main className="dashboard"><section className="dashboard-card dashboard-loading">Preparando tu jornada…</section></main></div>;
  }

  if (!data || error) {
    return <div className="app-layout"><Sidebar /><main className="dashboard"><section className="dashboard-card dashboard-error"><h1>No hemos podido preparar tu jornada</h1><p>{error}</p><button className="primary-action" onClick={() => void load()}>Reintentar</button></section></main></div>;
  }

  // «Tareas por revisar» lleva a las tareas entregadas con el filtro «Por revisar».
  const reviewPatientIds = data.attention.filter((item) => item.type === 'TASK_REVIEW').map((item) => taskReviewPatientId(item.href));
  // Paso 2 de «Tres cosas para probar»: las tareas entregadas de un paciente, dentro de su ficha.
  const firstReviewPatientId = reviewPatientIds.find(Boolean) ?? '';
  const waiting = waitingRows(data.attention, requests, viewer.userId);
  const people = peopleCount(waiting);
  const more = mayHaveMore(data.attention, data.summary);
  const today = data.sessions.filter(countsAsSession).length;

  return (
    <div className="app-layout">
      <Sidebar />
      <main className="dashboard day-page">
        <header className="dashboard-header">
          <div>
            <h1>{greetingFor(viewer.firstName || data.professional.firstName)}</h1>
            <p className="dashboard-subtitle">
              {longDay(now)}. Hoy {today === 0 ? 'no tienes sesiones' : `tienes ${sessionsLabel(today)}`}
              {people === 0 ? '.' : ` y ${peopleLabel(people, more)} ${people === 1 ? 'te está' : 'te están'} esperando.`}
            </p>
            {firstSteps && <p className="day-trial-link"><a href="#tres-cosas"><Icon name="sparkle" size={16} />{FIRST_STEPS_TEXT.title}: {firstStepsDone(firstSteps)} de 3 hechas</a></p>}
          </div>
          <div className="dashboard-actions">
            <Link href="/agenda?new=true" className="search-action"><Icon name="calendar" size={18} />Nueva cita</Link>
            <Link href="/patients" className="primary-action"><Icon name="plus" size={18} />Nuevo paciente</Link>
          </div>
        </header>

        {/* En espacios de prueba (tarjeta visible) no se pide «crear tu primer paciente». */}
        {!firstSteps && !data.onboarding.completed && !data.onboarding.dismissed && (
          <section className="dashboard-card onboarding-card">
            <div className="onboarding-copy">
              <p className="eyebrow">Primeros pasos</p>
              <h2>Deja AsePsico listo para tu consulta</h2>
              <p>Completa estas acciones básicas. Puedes seguir trabajando mientras avanzas.</p>
              <div className="onboarding-progress"><span style={{ width: `${(completedOnboarding / data.onboarding.checklist.length) * 100}%` }} /></div>
              <small>{completedOnboarding} de {data.onboarding.checklist.length} completados</small>
            </div>
            <div className="onboarding-list">
              {data.onboarding.checklist.map((item) => (
                <Link key={item.key} href={appHref(item.href)} className={item.done ? 'done' : ''}>
                  <span className="onboarding-check">{item.done ? <Icon name="check" size={14} /> : null}</span><strong>{item.label}</strong><Icon name="chevronRight" size={16} />
                </Link>
              ))}
              <button type="button" onClick={() => void dismissOnboarding()}>Ocultar por ahora</button>
            </div>
          </section>
        )}

        <div className="day-grid">
          <DayHero
            sessions={data.sessions}
            viewer={viewer}
            now={now}
            message={outcomeMessage}
            outcome={(session) => shouldAskOutcome(session, viewer) && (
              <SessionOutcomePrompt
                sessionId={session.id}
                context={outcomeContext(fullName(session.patient), session.startsAt)}
                onClosed={async (status) => { setOutcomeMessage(outcomeNotice(status, isOwnSession(session, viewer))); await refresh(); }}
              />
            )}
          />
          <nav className="day-tiles" aria-label="Pendiente">
            <Link href={tasksToReviewHref(reviewPatientIds)} className="day-card day-tile is-amber">
              <span className="day-tile-title"><Icon name="clipboard" />Por revisar</span><Count value={data.summary.pendingReviews} /><small>{data.summary.pendingReviews === 1 ? 'tarea entregada' : 'tareas entregadas'}</small><Icon name="arrowRight" size={18} className="day-tile-go" />
            </Link>
            <Link href="/messages" className="day-card day-tile is-blue">
              <span className="day-tile-title"><Icon name="message" />Mensajes</span><Count value={data.summary.unreadMessages} /><small>sin leer</small><Icon name="arrowRight" size={18} className="day-tile-go" />
            </Link>
            <Link href="/follow-up" className="day-card day-tile is-green">
              <span className="day-tile-title"><Icon name="trend" />Seguimientos</span><Count value={data.summary.followUps} /><small>sin próxima cita</small><Icon name="arrowRight" size={18} className="day-tile-go" />
            </Link>
          </nav>
          <DayWaiting rows={waiting} more={more} requestsFailed={requestsFailed} onRetry={() => void loadRequests()} />
          <AppointmentChangesCard hideWhenEmpty />
          {/* Debajo de la jornada: arriba empujaban «Preparar sesión» fuera de la pantalla, sobre todo en el móvil.
              Se llega con el enlace de la cabecera. */}
          <div className="day-trial" id="tres-cosas" tabIndex={-1}>
            {firstSteps && (
              <FirstStepsCard
                state={firstSteps}
                taskReviewHref={firstReviewPatientId ? patientTasksToReviewHref(firstReviewPatientId) : TASKS_TO_REVIEW_PAGE}
                onPortalIssued={() => setFirstSteps((current) => current ? { ...current, steps: { ...current.steps, portal: true } } : current)}
              />
            )}
            <SampleDataNotice viewer={viewer} />
          </div>
          <DayWeek week={week} userId={viewer.userId} now={now} onRetry={() => { setWeek({ state: 'loading' }); void loadWeek(); }} />
        </div>
      </main>
    </div>
  );
}
