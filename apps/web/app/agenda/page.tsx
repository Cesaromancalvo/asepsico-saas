'use client';

import {
  FormEvent,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import Sidebar from '../../components/Sidebar';
import Icon from '../../components/Icon';
import { api } from '@/lib/api';
import { isStaffWithProcessAccess, processLabel, useViewer } from '@/lib/clinical';
import { queryId, sessionHref } from '@/lib/routes';
import RescheduleSessionForm from '@/components/RescheduleSessionForm';
import { canRescheduleSession, PENDING_REQUESTS_NOTICE, rescheduleNoticeDate } from '@/lib/reschedule';
import { AGENDA_FOCUS_EVENT, takeAgendaFocus } from '@/lib/agenda-focus';
import SessionOutcomePrompt from '@/components/SessionOutcomePrompt';
import { isAwaitingOutcome, isOwnSession, outcomeContext, outcomeNotice, shouldAskOutcome } from '@/lib/session-outcome';

type TherapyModality =
  | 'IN_PERSON'
  | 'ONLINE'
  | 'HYBRID';

type SessionType =
  | 'INDIVIDUAL'
  | 'COUPLE'
  | 'FAMILY'
  | 'GROUP'
  | 'FOLLOW_UP'
  | 'ASSESSMENT';

// Vista general de /patients: el proceso llega sin título (puede revelar contenido clínico).
// A recepción (ASSISTANT) solo le llega el proceso ACTIVO con id, profesional y
// hasActiveProcess: sin estado ni modalidad.
type ClinicalProcessSummary = {
  id: string;
  modality?: TherapyModality;
  status?: string;
  hasActiveProcess?: boolean;
  therapist?: { id: string } | null;
};

type Patient = {
  id: string;
  firstName: string;
  lastName: string;
  summary?: {
    activeProcess: ClinicalProcessSummary | null;
  };
};

type SessionStatus =
  | 'SCHEDULED'
  | 'COMPLETED'
  | 'CANCELLED'
  | 'NO_SHOW';

type Session = {
  id: string;
  patientId: string;
  therapistId: string;
  // OWNER/ADMIN/THERAPIST. Recepción (ASSISTANT) no lo recibe: usa hasClinicalProcess.
  clinicalProcessId?: string | null;
  // Solo en la vista de recepción. Para asociar una cita nueva al proceso activo se usa
  // summary.activeProcess.id de la ficha del paciente, nunca el id que traiga una cita.
  hasClinicalProcess?: boolean;
  startsAt: string;
  endsAt: string;
  status: SessionStatus;
  type: SessionType;
  location?: string | null;
  videoCallUrl?: string | null;
  // GET /sessions (listado) no devuelve notes ni internalSummary: solo metadatos. Las notas
  // se ven y editan en el detalle /agenda/session/?id=….

  patient?: {
    id: string;
    firstName: string;
    lastName: string;
  };

  therapist?: {
    id: string;
    firstName: string;
    lastName: string;
  };

  // Sin título: puede revelar contenido clínico. A ASSISTANT (recepción) la API no le envía
  // clinicalProcess en absoluto (ni modalidad ni estado) ni clinicalProcessId, solo hasClinicalProcess.
  clinicalProcess?: {
    id: string;
    modality: TherapyModality;
    status: string;
  } | null;
};

type Page<T> = {
  data: T[];
  meta: {
    page: number;
    pageSize: number;
    total: number;
    totalPages: number;
  };
};

const STATUS_LABELS: Record<SessionStatus, string> = {
  SCHEDULED: 'Programada',
  COMPLETED: 'Completada',
  CANCELLED: 'Cancelada',
  NO_SHOW: 'No asistió',
};

const TYPE_LABELS: Record<SessionType, string> = {
  INDIVIDUAL: 'Individual',
  COUPLE: 'Pareja',
  FAMILY: 'Familiar',
  GROUP: 'Grupal',
  FOLLOW_UP: 'Seguimiento',
  ASSESSMENT: 'Evaluación',
};

const MODALITY_LABELS: Record<TherapyModality, string> = {
  IN_PERSON: 'Presencial',
  ONLINE: 'Online',
  HYBRID: 'Híbrida',
};

function startOfWeek(date: Date) {
  const result = new Date(date);
  const day = result.getDay();
  const difference = day === 0 ? -6 : 1 - day;

  result.setDate(result.getDate() + difference);
  result.setHours(0, 0, 0, 0);

  return result;
}

function addDays(date: Date, days: number) {
  const result = new Date(date);
  result.setDate(result.getDate() + days);

  return result;
}

function formatDateForInput(date: Date) {
  const pad = (value: number) =>
    String(value).padStart(2, '0');

  return [
    date.getFullYear(),
    '-',
    pad(date.getMonth() + 1),
    '-',
    pad(date.getDate()),
    'T',
    pad(date.getHours()),
    ':',
    pad(date.getMinutes()),
  ].join('');
}

/** `?semana=AAAA-MM-DD` → lunes de esa semana (o null si no es una fecha válida). */
function weekFromQuery(value: string | null): Date | null {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(year, month - 1, day);
  if (Number.isNaN(date.getTime()) || date.getDate() !== day) return null;
  return startOfWeek(date);
}

function sameDay(firstDate: Date, secondDate: Date) {
  return (
    firstDate.getFullYear() === secondDate.getFullYear() &&
    firstDate.getMonth() === secondDate.getMonth() &&
    firstDate.getDate() === secondDate.getDate()
  );
}

function formatTime(date: string) {
  return new Date(date).toLocaleTimeString('es-ES', {
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatDuration(startsAt: string, endsAt: string) {
  const start = new Date(startsAt).getTime();
  const end = new Date(endsAt).getTime();

  const minutes = Math.max(
    0,
    Math.round((end - start) / 60000),
  );

  return `${minutes} min`;
}

export default function AgendaPage() {
  const router = useRouter();

  // Las notas de sesión son contenido clínico: solo las escribe el profesional de la sesión,
  // que además trata al paciente (proceso ACTIVO). A cualquier otro la API le respondería 403 y
  // no crearía la cita, así que el campo solo se ofrece en ese caso (ver canWriteNotes).
  const viewer = useViewer();
  // Recepción (ASSISTANT) no ve nada del proceso clínico (regla dura 2). Mientras se carga el
  // usuario, por defecto oculto. Solo es una pista de UI: la API ya no se lo envía.
  const showProcessInfo = isStaffWithProcessAccess(viewer?.role);
  const [patients, setPatients] = useState<Patient[]>([]);
  const [sessions, setSessions] = useState<Session[]>([]);

  const [selectedPatientId, setSelectedPatientId] =
    useState('');

  const [weekStart, setWeekStart] = useState(() =>
    startOfWeek(new Date()),
  );

  const [newSessionOpen, setNewSessionOpen] =
    useState(false);

  // «Cambiar fecha u hora» desde la vista semanal y cita recién movida (se resalta).
  const [reschedulingId, setReschedulingId] =
    useState<string | null>(null);
  const [movedId, setMovedId] =
    useState<string | null>(null);
  const formTopRef = useRef<HTMLDivElement>(null);
  // Paciente pedido por URL (?patientId=…) a la espera de que cargue la lista.
  const [requestedPatientId, setRequestedPatientId] =
    useState('');

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [successMessage, setSuccessMessage] =
    useState('');

  const weekEnd = useMemo(
    () => addDays(weekStart, 7),
    [weekStart],
  );

  const days = useMemo(
    () =>
      Array.from({ length: 7 }, (_, index) =>
        addDays(weekStart, index),
      ),
    [weekStart],
  );

  const selectedPatient =
    patients.find(
      (patient) => patient.id === selectedPatientId,
    ) ?? null;

  const activeProcess =
    selectedPatient?.summary?.activeProcess ?? null;

  const canWriteNotes = Boolean(
    viewer?.isClinician &&
      viewer.userId &&
      activeProcess?.status === 'ACTIVE' &&
      activeProcess.therapist?.id === viewer.userId,
  );

  async function loadAgenda() {
    try {
      setLoading(true);
      setError('');

      const [patientsPage, sessionsPage] =
        await Promise.all([
          api<Page<Patient>>(
            '/patients?status=ACTIVE&pageSize=100',
          ),
          api<Page<Session>>(
            `/sessions?from=${weekStart.toISOString()}&to=${weekEnd.toISOString()}&pageSize=100`,
          ),
        ]);

      setPatients(patientsPage.data);
      setSessions(sessionsPage.data);
    } catch (loadError) {
      setError(
        loadError instanceof Error
          ? loadError.message
          : 'No se pudo cargar la agenda.',
      );
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadAgenda();
  }, [weekStart, weekEnd]);

  // Enlaces de otras pantallas: «Nueva cita» (?new=true), desde la ficha (?patientId=…) y
  // «Ver en la agenda» tras mover una cita (?semana=AAAA-MM-DD). Se leen una vez al entrar.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const week = weekFromQuery(params.get('semana'));
    if (week) setWeekStart(week);
    const patientId = queryId(params.get('patientId'));
    if (params.get('new') === 'true' || patientId) {
      setNewSessionOpen(true);
      if (patientId) setRequestedPatientId(patientId);
    }
    // Se limpia la URL: al cerrar el formulario y recargar, no vuelve a abrirse.
    if (params.has('new') || params.has('patientId') || params.has('semana')) {
      window.history.replaceState(null, '', window.location.pathname);
    }
  }, []);

  // Preselecciona el paciente pedido en cuanto llega la lista (solo si está entre los activos).
  useEffect(() => {
    if (!requestedPatientId || loading) return;
    if (patients.some((patient) => patient.id === requestedPatientId)) {
      setSelectedPatientId(requestedPatientId);
    }
    setRequestedPatientId('');
  }, [requestedPatientId, patients, loading]);

  // Al abrir un formulario, se lleva a la vista (en el móvil queda por encima de la semana).
  useEffect(() => {
    if (newSessionOpen || reschedulingId) {
      const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
      formTopRef.current?.scrollIntoView({ block: 'start', behavior: reduceMotion ? 'auto' : 'smooth' });
    }
  }, [newSessionOpen, reschedulingId]);

  // «Ver en la agenda» desde un aviso: la cita llega en memoria (nunca por la URL). Se abre su
  // semana y se resalta como una cita recién movida. También si la agenda ya estaba abierta.
  useEffect(() => {
    const applyFocus = () => {
      const focus = takeAgendaFocus();
      if (!focus) return;
      setMovedId(focus.sessionId);
      setWeekStart((current) => {
        const target = startOfWeek(new Date(focus.startsAt));
        return target.getTime() === current.getTime() ? current : target;
      });
    };
    applyFocus();
    window.addEventListener(AGENDA_FOCUS_EVENT, applyFocus);
    return () => window.removeEventListener(AGENDA_FOCUS_EVENT, applyFocus);
  }, []);

  // La cita resaltada se lleva a la vista en cuanto está pintada (en el móvil la semana se desplaza
  // en horizontal).
  useEffect(() => {
    if (!movedId || loading) return;
    const node = document.getElementById(`cita-${movedId}`);
    if (!node) return;
    const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    node.scrollIntoView({ block: 'nearest', inline: 'center', behavior: reduceMotion ? 'auto' : 'smooth' });
  }, [movedId, loading, sessions]);

  // El resaltado de la cita movida se apaga solo.
  useEffect(() => {
    if (!movedId) return;
    const timer = setTimeout(() => setMovedId(null), 8000);
    return () => clearTimeout(timer);
  }, [movedId]);

  function getPatientName(session: Session) {
    if (session.patient) {
      return `${session.patient.firstName} ${session.patient.lastName}`;
    }

    const patient = patients.find(
      (currentPatient) =>
        currentPatient.id === session.patientId,
    );

    if (!patient) {
      return 'Paciente';
    }

    return `${patient.firstName} ${patient.lastName}`;
  }

  function getPatientInitials(session: Session) {
    const patient = patients.find(
      (currentPatient) =>
        currentPatient.id === session.patientId,
    );

    const firstName =
      session.patient?.firstName ??
      patient?.firstName;

    const lastName =
      session.patient?.lastName ??
      patient?.lastName;

    if (!firstName && !lastName) {
      return 'P';
    }

    const firstInitial =
      firstName?.charAt(0).toUpperCase() ?? '';

    const lastInitial =
      lastName?.charAt(0).toUpperCase() ?? '';

    return `${firstInitial}${lastInitial}` || 'P';
  }

  function sessionsForDay(day: Date) {
    return sessions
      .filter((session) =>
        sameDay(new Date(session.startsAt), day),
      )
      .sort(
        (firstSession, secondSession) =>
          new Date(firstSession.startsAt).getTime() -
          new Date(secondSession.startsAt).getTime(),
      );
  }

  function closeNewSessionForm() {
    setNewSessionOpen(false);
    setSelectedPatientId('');
    setError('');
    setSuccessMessage('');
  }

  async function createSession(
    event: FormEvent<HTMLFormElement>,
  ) {
    event.preventDefault();

    const form = event.currentTarget;
    const formData = new FormData(form);

    const startsAtValue = String(
      formData.get('startsAt') || '',
    );

    const patientId = String(
      formData.get('patientId') || '',
    );

    const duration = Number(
      formData.get('duration') || 50,
    );

    const sessionType = String(
      formData.get('type') || 'INDIVIDUAL',
    ) as SessionType;

    if (!patientId) {
      setError('Selecciona un paciente.');
      return;
    }

    if (!startsAtValue) {
      setError(
        'Selecciona la fecha y hora de inicio.',
      );
      return;
    }

    if (
      Number.isNaN(duration) ||
      duration <= 0
    ) {
      setError(
        'La duración de la sesión no es válida.',
      );
      return;
    }

    const patient = patients.find(
      (item) => item.id === patientId,
    );

    if (!patient) {
      setError(
        'El paciente seleccionado no es válido.',
      );
      return;
    }

    const process =
      patient.summary?.activeProcess ?? null;

    const startsAt = new Date(startsAtValue);

    if (Number.isNaN(startsAt.getTime())) {
      setError(
        'La fecha de inicio no es válida.',
      );
      return;
    }

    const endsAt = new Date(
      startsAt.getTime() +
        duration * 60 * 1000,
    );

    const location = String(
      formData.get('location') || '',
    ).trim();

    const videoCallUrl = String(
      formData.get('videoCallUrl') || '',
    ).trim();

    const notes = String(
      formData.get('notes') || '',
    ).trim();

    const payload: {
      patientId: string;
      clinicalProcessId?: string;
      startsAt: string;
      endsAt: string;
      type: SessionType;
      location?: string;
      videoCallUrl?: string;
      notes?: string;
    } = {
      patientId,
      startsAt: startsAt.toISOString(),
      endsAt: endsAt.toISOString(),
      type: sessionType,
    };

    if (process?.id) {
      payload.clinicalProcessId = process.id;
    }

    if (location) {
      payload.location = location;
    }

    if (videoCallUrl) {
      payload.videoCallUrl = videoCallUrl;
    }

    if (notes && canWriteNotes) {
      payload.notes = notes;
    }

    try {
      setSaving(true);
      setError('');
      setSuccessMessage('');

      await api('/sessions', {
        method: 'POST',
        body: JSON.stringify(payload),
      });

      form.reset();
      setSelectedPatientId('');
      setNewSessionOpen(false);
      setSuccessMessage(
        'La sesión se ha creado correctamente.',
      );

      await loadAgenda();
    } catch (createError) {
      setError(
        createError instanceof Error
          ? createError.message
          : 'No se pudo crear la sesión.',
      );
    } finally {
      setSaving(false);
    }
  }

  async function closeSession(
    sessionId: string,
    status: 'COMPLETED' | 'CANCELLED' | 'NO_SHOW',
  ) {
    try {
      setError('');
      setSuccessMessage('');

      await api(`/sessions/${sessionId}/close`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      });

      setSuccessMessage(
        'La sesión se ha actualizado correctamente.',
      );

      await loadAgenda();
    } catch (closeError) {
      setError(
        closeError instanceof Error
          ? closeError.message
          : 'No se pudo actualizar la sesión.',
      );
    }
  }

  const reschedulingSession =
    sessions.find((session) => session.id === reschedulingId) ?? null;

  const weekLabel = `${weekStart.toLocaleDateString(
    'es-ES',
    {
      day: 'numeric',
      month: 'long',
    },
  )} – ${addDays(weekStart, 6).toLocaleDateString(
    'es-ES',
    {
      day: 'numeric',
      month: 'long',
      year: 'numeric',
    },
  )}`;

  const defaultSessionDate = useMemo(() => {
    const date = new Date();
    date.setSeconds(0, 0);

    const roundedMinutes =
      Math.ceil(date.getMinutes() / 5) * 5;

    date.setMinutes(roundedMinutes);

    if (
      date < weekStart ||
      date >= weekEnd
    ) {
      const firstDay = new Date(weekStart);
      firstDay.setHours(10, 0, 0, 0);

      return formatDateForInput(firstDay);
    }

    return formatDateForInput(date);
  }, [weekStart, weekEnd]);

  return (
    <div className="app-layout">
      <Sidebar syncText="Agenda conectada con procesos clínicos" />

      <main className="dashboard">
        <header className="dashboard-header">
          <div>
            <p className="eyebrow">AGENDA</p>
            <h1>Planificación semanal</h1>

            <p className="dashboard-subtitle">
              {weekLabel}
            </p>
          </div>

          <div className="dashboard-actions">
            <button
              type="button"
              className="agenda-navigation-button"
              onClick={() => {
                setSuccessMessage('');
                setWeekStart((currentWeek) =>
                  addDays(currentWeek, -7),
                );
              }}
            >
              <Icon name="chevronLeft" size={18} /><span className="agenda-nav-label">Semana anterior</span>
            </button>

            <button
              type="button"
              className="agenda-navigation-button"
              onClick={() => {
                setSuccessMessage('');
                setWeekStart(
                  startOfWeek(new Date()),
                );
              }}
            >
              Hoy
            </button>

            <button
              type="button"
              className="agenda-navigation-button"
              onClick={() => {
                setSuccessMessage('');
                setWeekStart((currentWeek) =>
                  addDays(currentWeek, 7),
                );
              }}
            >
              <span className="agenda-nav-label">Semana siguiente</span><Icon name="chevronRight" size={18} />
            </button>

            <button
              type="button"
              className="primary-action"
              onClick={() => {
                setError('');
                setSuccessMessage('');
                setReschedulingId(null);
                setNewSessionOpen(true);
              }}
            >
              <Icon name="plus" size={18} />Nueva sesión
            </button>
          </div>
        </header>

        <nav className="bk-agenda-links" aria-label="Reserva de citas desde el portal">
          <Link href="/agenda/solicitudes"><Icon name="inbox" size={16} />Solicitudes de cita</Link>
          <Link href="/agenda/disponibilidad"><Icon name="clock" size={16} />Mi disponibilidad</Link>
        </nav>

        {error && (
          <div
            className="dashboard-card agenda-error"
            role="alert"
          >
            {error}
          </div>
        )}

        {successMessage && (
          <div
            className="dashboard-card"
            role="status"
            style={{
              padding: '16px',
              marginBottom: '20px',
              border: '1px solid rgba(0, 120, 90, 0.2)',
              background: 'rgba(0, 120, 90, 0.08)',
              color: '#075c47',
            }}
          >
            {successMessage}
          </div>
        )}

        <div ref={formTopRef} className="agenda-form-anchor" />

        {reschedulingSession && (
          <RescheduleSessionForm<Session>
            key={reschedulingSession.id}
            session={reschedulingSession}
            patientName={getPatientName(reschedulingSession)}
            onCancel={() => setReschedulingId(null)}
            onSaved={async (_updated, range, timeZone) => {
              const movedSessionId = reschedulingSession.id;
              setReschedulingId(null);
              setError('');
              setSuccessMessage(
                `Cita de ${getPatientName(reschedulingSession)} movida al ${rescheduleNoticeDate(range.startsAt, timeZone)}. ${PENDING_REQUESTS_NOTICE}`,
              );
              setMovedId(movedSessionId);
              const targetWeek = startOfWeek(new Date(range.startsAt));
              if (targetWeek.getTime() !== weekStart.getTime()) {
                setWeekStart(targetWeek); // recarga la semana de destino
              } else {
                await loadAgenda();
              }
            }}
          />
        )}

        {newSessionOpen && (
          <section className="dashboard-card agenda-form-card">
            <div className="card-heading">
              <div>
                <p className="eyebrow">
                  NUEVA SESIÓN
                </p>

                <h2>Programar una cita</h2>
              </div>

              <button
                type="button"
                className="small-secondary"
                onClick={closeNewSessionForm}
              >
                Cerrar
              </button>
            </div>

            <form
              className="agenda-form"
              onSubmit={createSession}
            >
              <label>
                <span>Paciente</span>

                <select
                  name="patientId"
                  required
                  autoFocus
                  value={selectedPatientId}
                  onChange={(event) => {
                    setSelectedPatientId(
                      event.target.value,
                    );
                    setError('');
                    setSuccessMessage('');
                  }}
                >
                  <option value="" disabled>
                    Selecciona un paciente
                  </option>

                  {patients.map((patient) => (
                    <option
                      key={patient.id}
                      value={patient.id}
                    >
                      {patient.firstName}{' '}
                      {patient.lastName}
                    </option>
                  ))}
                </select>
              </label>

              <label>
                <span>Proceso clínico</span>

                <input
                  type="text"
                  readOnly
                  value={
                    activeProcess
                      ? processLabel({
                          status:
                            activeProcess.status,
                          hasActiveProcess:
                            activeProcess.hasActiveProcess,
                        })
                      : 'Sin proceso clínico activo'
                  }
                />
              </label>

              {showProcessInfo && (
              <label>
                <span>Modalidad</span>

                <input
                  type="text"
                  readOnly
                  value={
                    activeProcess?.modality
                      ? MODALITY_LABELS[
                          activeProcess.modality
                        ]
                      : 'No asociada'
                  }
                />
              </label>
              )}

              {selectedPatient && !activeProcess && (
                <div
                  className="agenda-form-notes"
                  style={{
                    padding: '12px',
                    borderRadius: '10px',
                    background:
                      'rgba(230, 158, 0, 0.1)',
                    color: '#755100',
                  }}
                >
                  Este paciente no tiene un proceso
                  clínico activo. La cita se intentará
                  guardar sin asociarla a un proceso.
                </div>
              )}

              {activeProcess && (
                <div
                  className="agenda-form-notes"
                  style={{
                    padding: '12px',
                    borderRadius: '10px',
                    background:
                      'rgba(0, 120, 90, 0.08)',
                    color: '#075c47',
                  }}
                >
                  La sesión se asociará al proceso
                  clínico actual del paciente
                  {showProcessInfo && (
                    <>
                      {' '}(
                      <strong>
                        {processLabel(activeProcess)}
                      </strong>
                      )
                    </>
                  )}
                  .
                </div>
              )}

              <label>
                <span>Tipo de sesión</span>

                <select
                  name="type"
                  defaultValue="INDIVIDUAL"
                >
                  <option value="INDIVIDUAL">
                    Individual
                  </option>

                  <option value="ASSESSMENT">
                    Evaluación
                  </option>

                  <option value="FOLLOW_UP">
                    Seguimiento
                  </option>

                  <option value="COUPLE">
                    Pareja
                  </option>

                  <option value="FAMILY">
                    Familiar
                  </option>

                  <option value="GROUP">
                    Grupal
                  </option>
                </select>
              </label>

              <label>
                <span>Inicio</span>

                <input
                  name="startsAt"
                  type="datetime-local"
                  required
                  defaultValue={defaultSessionDate}
                />
              </label>

              <label>
                <span>Duración</span>

                <select
                  name="duration"
                  defaultValue="50"
                >
                  <option value="30">
                    30 min
                  </option>

                  <option value="45">
                    45 min
                  </option>

                  <option value="50">
                    50 min
                  </option>

                  <option value="60">
                    60 min
                  </option>

                  <option value="90">
                    90 min
                  </option>
                </select>
              </label>

              <label>
                <span>Ubicación</span>

                <input
                  name="location"
                  type="text"
                  placeholder="Ej. Consulta 2"
                />
              </label>

              <label>
                <span>
                  Enlace de videollamada
                </span>

                <input
                  name="videoCallUrl"
                  type="url"
                  placeholder="https://..."
                />
              </label>

              {canWriteNotes && (
                <label className="agenda-form-notes">
                  <span>Notas</span>

                  <textarea
                    name="notes"
                    rows={3}
                    placeholder="Ej.: traer el justificante; llega 10 min tarde"
                  />
                </label>
              )}

              <div className="agenda-form-actions">
                <button
                  type="button"
                  className="small-secondary"
                  onClick={closeNewSessionForm}
                >
                  Cancelar
                </button>

                <button
                  type="submit"
                  className="primary-action"
                  disabled={
                    saving ||
                    !selectedPatientId
                  }
                >
                  {saving
                    ? 'Guardando...'
                    : 'Guardar sesión'}
                </button>
              </div>
            </form>
          </section>
        )}

        <section className="agenda-week">
          {days.map((day) => {
            const daySessions =
              sessionsForDay(day);

            const isToday = sameDay(
              day,
              new Date(),
            );

            return (
              <article
                key={day.toISOString()}
                className={`agenda-day ${
                  isToday ? 'is-today' : ''
                }`}
              >
                <header className="agenda-day-header">
                  <div>
                    <span>
                      {day.toLocaleDateString(
                        'es-ES',
                        {
                          weekday: 'short',
                        },
                      )}
                    </span>

                    <strong>
                      {day.getDate()}
                    </strong>
                  </div>

                  <small>
                    {daySessions.length}{' '}
                    {daySessions.length === 1
                      ? 'sesión'
                      : 'sesiones'}
                  </small>
                </header>

                <div className="agenda-day-content">
                  {loading ? (
                    <p className="agenda-empty">
                      Cargando...
                    </p>
                  ) : daySessions.length === 0 ? (
                    <p className="agenda-empty">
                      Sin sesiones
                    </p>
                  ) : (
                    daySessions.map((session) => (
                      <div
                        key={session.id}
                        id={`cita-${session.id}`}
                        className={`agenda-session agenda-session-${session.status.toLowerCase()}${
                          movedId === session.id ? ' is-moved' : ''
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() =>
                            router.push(
                              sessionHref(session.id),
                            )
                          }
                          style={{
                            display: 'block',
                            width: '100%',
                            padding: 0,
                            border: 0,
                            background:
                              'transparent',
                            textAlign: 'left',
                            cursor: 'pointer',
                          }}
                          aria-label={`Abrir sesión de ${getPatientName(
                            session,
                          )}`}
                        >
                          <div className="agenda-session-time">
                            <strong>
                              {formatTime(
                                session.startsAt,
                              )}
                            </strong>

                            <span>
                              {formatDuration(
                                session.startsAt,
                                session.endsAt,
                              )}
                            </span>
                          </div>

                          <div className="agenda-session-patient">
                            <span className="agenda-session-avatar">
                              {getPatientInitials(
                                session,
                              )}
                            </span>

                            <div>
                              <strong>
                                {getPatientName(
                                  session,
                                )}
                              </strong>

                              <small>
                                {
                                  TYPE_LABELS[
                                    session.type
                                  ]
                                }
                              </small>
                              <span
                                className={`ui-chip agenda-status-chip status-${session.status.toLowerCase()}`}
                                title={STATUS_LABELS[session.status]}
                              >
                                <span className="agenda-status-chip-label">
                                  {
                                    STATUS_LABELS[
                                      session.status
                                    ]
                                  }
                                </span>
                              </span>
                            </div>
                          </div>

                          {showProcessInfo && session.clinicalProcess && (
                            <p className="agenda-session-notes">
                              {processLabel(
                                session.clinicalProcess,
                              )}
                            </p>
                          )}

                          {/* Recepción no recibe clinicalProcess ni su id: el aviso solo cuando de verdad no hay proceso. */}
                          {!session.clinicalProcess && !session.clinicalProcessId && session.hasClinicalProcess !== true && (
                            <p className="agenda-session-notes">
                              Sin proceso clínico
                              asociado
                            </p>
                          )}

                          {session.therapist && (
                            <p className="agenda-session-notes">
                              Terapeuta:{' '}
                              {
                                session.therapist
                                  .firstName
                              }{' '}
                              {
                                session.therapist
                                  .lastName
                              }
                            </p>
                          )}

                          {session.location && (
                            <p className="agenda-session-notes">
                              Ubicación:{' '}
                              {session.location}
                            </p>
                          )}

                        </button>

                        {session.videoCallUrl && (
                          <p className="agenda-session-notes">
                            <a
                              href={
                                session.videoCallUrl
                              }
                              target="_blank"
                              rel="noreferrer"
                              onClick={(event) =>
                                event.stopPropagation()
                              }
                            >
                              Abrir videollamada
                            </a>
                          </p>
                        )}

                        {/* Ya empezó y sigue programada: «¿Se hizo esta sesión?» a quien la API deja cerrarla. */}
                        {shouldAskOutcome(session, viewer) && (
                          <SessionOutcomePrompt
                            sessionId={session.id}
                            context={outcomeContext(getPatientName(session), session.startsAt)}
                            onClosed={async (status) => {
                              setError('');
                              setSuccessMessage(outcomeNotice(status, isOwnSession(session, viewer)));
                              await loadAgenda();
                            }}
                          />
                        )}

                        {session.status ===
                          'SCHEDULED' && !isAwaitingOutcome(session) && (
                          <div className="agenda-session-actions">
                            {canRescheduleSession(session, viewer) && (
                              <button
                                type="button"
                                className="agenda-reschedule-button"
                                aria-label={`Cambiar fecha u hora de la cita de ${getPatientName(session)}`}
                                onClick={() => {
                                  setError('');
                                  setSuccessMessage('');
                                  setNewSessionOpen(false);
                                  setReschedulingId(session.id);
                                }}
                              >
                                Cambiar fecha u hora
                              </button>
                            )}

                            <button
                              type="button"
                              onClick={() =>
                                closeSession(
                                  session.id,
                                  'COMPLETED',
                                )
                              }
                            >
                              Completar
                            </button>

                            <button
                              type="button"
                              onClick={() =>
                                closeSession(
                                  session.id,
                                  'NO_SHOW',
                                )
                              }
                            >
                              No asistió
                            </button>

                            <button
                              type="button"
                              onClick={() =>
                                closeSession(
                                  session.id,
                                  'CANCELLED',
                                )
                              }
                            >
                              Cancelar
                            </button>
                          </div>
                        )}
                      </div>
                    ))
                  )}
                </div>
              </article>
            );
          })}
        </section>
      </main>
    </div>
  );
}