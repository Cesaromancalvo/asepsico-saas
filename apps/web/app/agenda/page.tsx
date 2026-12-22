'use client';

import {
  FormEvent,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import Link from 'next/link';
import Sidebar from '../../components/Sidebar';
import Icon, { IconName } from '../../components/Icon';
import { api } from '@/lib/api';
import { isStaffWithProcessAccess, processLabel, useViewer } from '@/lib/clinical';
import { queryId, sessionHref } from '@/lib/routes';
import RescheduleSessionForm from '@/components/RescheduleSessionForm';
import { canRescheduleSession, PENDING_REQUESTS_NOTICE, rescheduleNoticeDate } from '@/lib/reschedule';
import { AGENDA_FOCUS_EVENT, takeAgendaFocus } from '@/lib/agenda-focus';
import SessionMenu, { SessionMenuItem } from '@/components/SessionMenu';
import { cancelSessionQuestion, canCloseSession, isOwnSession, outcomeNotice } from '@/lib/session-outcome';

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

const STATUS_CLASS: Record<SessionStatus, string> = {
  SCHEDULED: 'scheduled',
  COMPLETED: 'done',
  NO_SHOW: 'noshow',
  CANCELLED: 'cancelled',
};

// El estado nunca depende solo del color: siempre icono + texto (A8).
const STATUS_ICONS: Record<SessionStatus, IconName> = {
  SCHEDULED: 'clock',
  COMPLETED: 'check',
  NO_SHOW: 'alert',
  CANCELLED: 'close',
};

const MODALITY_ICONS: Record<TherapyModality, IconName> = {
  IN_PERSON: 'pin',
  ONLINE: 'video',
  HYBRID: 'hybrid',
};

/** «23 – 29 de noviembre de 2026» (o «30 de noviembre – 6 de diciembre de 2026»). */
function formatWeekLabel(start: Date) {
  const end = addDays(start, 6);
  const month = (date: Date) => date.toLocaleDateString('es-ES', { month: 'long' });
  const tail = `${end.getDate()} de ${month(end)} de ${end.getFullYear()}`;
  if (start.getMonth() === end.getMonth()) return `${start.getDate()} – ${tail}`;
  if (start.getFullYear() === end.getFullYear()) return `${start.getDate()} de ${month(start)} – ${tail}`;
  return `${start.getDate()} de ${month(start)} de ${start.getFullYear()} – ${tail}`;
}

function personInitials(person: { firstName: string; lastName: string }) {
  return `${person.firstName.charAt(0)}${person.lastName.charAt(0)}`.toUpperCase();
}

function plural(count: number, singular: string, pluralForm: string) {
  return `${count} ${count === 1 ? singular : pluralForm}`;
}

export default function AgendaPage() {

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
  // La carga de la semana falló (distinto de un error al guardar): las columnas no dicen «Sin sesiones».
  const [loadFailed, setLoadFailed] = useState(false);

  // Hora del cliente para «Hoy», la línea de la hora actual, «Completar» y «pendientes hoy».
  // Se refresca cada 30 s; la API sigue validando cada cierre.
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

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
      setLoadFailed(false);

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
      setLoadFailed(true);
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

      const closed = sessions.find((session) => session.id === sessionId);
      setSuccessMessage(
        outcomeNotice(status, closed ? isOwnSession(closed, viewer) : false),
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

  const weekLabel = formatWeekLabel(weekStart);
  const weekIncludesToday = now >= weekStart && now < weekEnd;

  // Resumen de la semana (B6), con lo ya cargado: sin llamadas nuevas ni datos clínicos.
  const weekCount = sessions.filter((session) => session.status !== 'CANCELLED').length;
  const pendingToday = sessions.filter((session) =>
    session.status === 'SCHEDULED' &&
    sameDay(new Date(session.startsAt), now) &&
    new Date(session.endsAt).getTime() > now.getTime(),
  ).length;
  const weekSummary = weekIncludesToday
    ? `${plural(weekCount, 'sesión', 'sesiones')} · ${plural(pendingToday, 'pendiente', 'pendientes')} hoy`
    : plural(weekCount, 'sesión', 'sesiones');

  // Iniciales del profesional (D6/B7). Sin llamada nueva no se sabe cuántos profesionales tiene
  // la consulta: se deduce de lo cargado (citas de la semana y profesional del proceso activo de
  // cada paciente). Con uno solo no se pintan. Con varios: en las citas ajenas, y en todas para
  // recepción. A un THERAPIST la API solo le devuelve sus citas, así que no las verá.
  const professionalIds = new Set<string>();
  sessions.forEach((session) => professionalIds.add(session.therapistId));
  patients.forEach((patient) => {
    const therapistId = patient.summary?.activeProcess?.therapist?.id;
    if (therapistId) professionalIds.add(therapistId);
  });
  if (viewer?.isClinician && viewer.userId) professionalIds.add(viewer.userId);
  const teamWorkspace = professionalIds.size > 1;

  function showTherapistInitials(session: Session) {
    if (!teamWorkspace || !session.therapist) return false;
    return viewer?.role === 'ASSISTANT' || session.therapistId !== viewer?.userId;
  }

  function menuItems(session: Session): SessionMenuItem[] {
    const items: SessionMenuItem[] = [
      { key: 'open', label: 'Abrir sesión', icon: 'external', href: sessionHref(session.id) },
    ];
    if (session.videoCallUrl) {
      items.push({ key: 'video', label: 'Abrir videollamada', icon: 'video', href: session.videoCallUrl, external: true });
    }
    if (canRescheduleSession(session, viewer, now)) {
      items.push({
        key: 'reschedule',
        label: 'Cambiar fecha u hora',
        icon: 'calendar',
        onSelect: () => {
          setError('');
          setSuccessMessage('');
          setNewSessionOpen(false);
          setReschedulingId(session.id);
        },
      });
    }
    // Las acciones de estado, solo si la cita sigue programada y la API deja cerrarla a este rol (A9).
    if (session.status === 'SCHEDULED' && canCloseSession(session, viewer)) {
      items.push(
        { key: 'complete', label: 'Marcar como completada', icon: 'check', separatorBefore: true, onSelect: () => void closeSession(session.id, 'COMPLETED') },
        { key: 'noshow', label: 'Marcar «No asistió»', icon: 'alert', onSelect: () => void closeSession(session.id, 'NO_SHOW') },
        {
          key: 'cancel',
          separatorBefore: true,
          label: 'Cancelar sesión…',
          icon: 'close',
          danger: true,
          // Única acción con consecuencias para el paciente: pide confirmación (A7), mismo patrón
          // que Biblioteca y Mensajes. Si se rechaza, no cambia nada.
          onSelect: () => {
            const question = cancelSessionQuestion(getPatientName(session), formatTime(session.startsAt), session.startsAt);
            if (window.confirm(question)) void closeSession(session.id, 'CANCELLED');
          },
        },
      );
    }
    return items;
  }

  function menuDetails(session: Session) {
    const details: { term: string; value: string }[] = [
      { term: 'Tipo', value: TYPE_LABELS[session.type] },
      // En columnas estrechas con videollamada la duración no cabe en la tarjeta: aquí siempre está.
      { term: 'Duración', value: formatDuration(session.startsAt, session.endsAt) },
    ];
    if (session.therapist) {
      details.push({ term: 'Profesional', value: `${session.therapist.firstName} ${session.therapist.lastName}` });
    }
    if (session.location) {
      details.push({ term: 'Ubicación', value: session.location });
    }
    // Recepción no recibe clinicalProcess ni su id: el aviso solo cuando de verdad no hay proceso.
    if (!session.clinicalProcess && !session.clinicalProcessId && session.hasClinicalProcess !== true) {
      details.push({ term: 'Proceso', value: 'Sin proceso clínico asociado' });
    }
    return details;
  }

  function renderSession(session: Session) {
    const patientName = getPatientName(session);
    const time = formatTime(session.startsAt);
    const statusKey = STATUS_CLASS[session.status];
    const modality = session.clinicalProcess?.modality;
    // Ya ha terminado y sigue programada: cierre en 1 clic (A6), solo si este rol puede cerrarla.
    // «Por cerrar»: programada y ya terminada (para todos los roles; es un estado derivado, no nuevo).
    const overdue = session.status === 'SCHEDULED' && new Date(session.endsAt).getTime() < now.getTime();
    const canCompleteNow =
      session.status === 'SCHEDULED' &&
      new Date(session.endsAt).getTime() < now.getTime() &&
      canCloseSession(session, viewer);
    const therapistName = session.therapist ? `${session.therapist.firstName} ${session.therapist.lastName}` : '';

    return (
      <div
        key={session.id}
        id={`cita-${session.id}`}
        className={`appt appt--${statusKey}${movedId === session.id ? ' is-moved' : ''}`}
      >
        <div className="appt-top">
          <span className="appt-time">{time}</span>
          <span className="appt-dur">{formatDuration(session.startsAt, session.endsAt)}</span>
          <div className="appt-tools">
            {session.videoCallUrl && (
              <a
                className="appt-tool is-video"
                href={session.videoCallUrl}
                target="_blank"
                rel="noopener noreferrer"
                aria-label={`Abrir videollamada con ${patientName}, ${time} (se abre en otra pestaña)`}
                title="Abrir videollamada"
              >
                <Icon name="video" size={18} />
              </a>
            )}
            <SessionMenu
              label={`Acciones de la sesión de ${patientName}, ${time}`}
              title={`${patientName} · ${time}`}
              details={menuDetails(session)}
              items={menuItems(session)}
            />
          </div>
        </div>

        {/* El enlace del nombre cubre la tarjeta con ::after: cualquier zona que no sea un botón abre la sesión. */}
        <Link className="appt-name" href={sessionHref(session.id)}>
          {patientName}
        </Link>

        {(modality || session.type !== 'INDIVIDUAL' || showTherapistInitials(session)) && (
        <div className="appt-meta">
          <span className="appt-meta-text">
            {modality && (
              <>
                <Icon name={MODALITY_ICONS[modality]} size={14} />
                {MODALITY_LABELS[modality]}
              </>
            )}
            {session.type !== 'INDIVIDUAL' && (
              <>{modality ? ' · ' : ''}{TYPE_LABELS[session.type]}</>
            )}
          </span>
          {showTherapistInitials(session) && session.therapist && (
            <span className="appt-who" role="img" title={`Profesional: ${therapistName}`} aria-label={`Profesional: ${therapistName}`}>
              {personInitials(session.therapist)}
            </span>
          )}
        </div>
        )}

        <div className={`appt-status s-${statusKey}${canCompleteNow ? ' has-complete' : ''}`}>
          <Icon name={STATUS_ICONS[session.status]} size={14} />
          <span className="appt-status-label">{overdue ? 'Por cerrar' : STATUS_LABELS[session.status]}</span>
          {canCompleteNow && (
            // Versión compacta (icono) en columnas estrechas; con sitio se ve también «Completar».
            <button
              type="button"
              className="appt-complete"
              aria-label={`Completar la sesión de ${patientName}, ${time}`}
              title="Marcar como completada"
              onClick={() => void closeSession(session.id, 'COMPLETED')}
            >
              <Icon name="check" size={16} />
            </button>
          )}
        </div>
      </div>
    );
  }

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
      <Sidebar />

      <main className="dashboard">
        <header className="agenda-head">
          <h1>Agenda</h1>
          <div className="agenda-head-actions">
            <Link className="btn-ghost" href="/agenda/solicitudes"><Icon name="inbox" size={18} />Solicitudes de cita</Link>
            <Link className="btn-ghost" href="/agenda/disponibilidad"><Icon name="clock" size={18} />Mi disponibilidad</Link>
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

        <div className="agenda-toolbar">
          <div className="week-nav" role="group" aria-label="Cambiar de semana">
            <button
              type="button"
              aria-label="Semana anterior"
              title="Semana anterior"
              onClick={() => {
                setSuccessMessage('');
                setWeekStart((currentWeek) => addDays(currentWeek, -7));
              }}
            >
              <Icon name="chevronLeft" size={18} />
            </button>
            <button
              type="button"
              onClick={() => {
                setSuccessMessage('');
                setWeekStart(startOfWeek(new Date()));
              }}
            >
              Hoy
            </button>
            <button
              type="button"
              aria-label="Semana siguiente"
              title="Semana siguiente"
              onClick={() => {
                setSuccessMessage('');
                setWeekStart((currentWeek) => addDays(currentWeek, 7));
              }}
            >
              <Icon name="chevronRight" size={18} />
            </button>
          </div>
          <h2 className="week-label">{weekLabel}</h2>
          {!loading && !loadFailed && (
            <p className="week-sum" aria-live="polite">{weekSummary}</p>
          )}
        </div>

        {error && (
          <div
            className="dashboard-card agenda-error"
            role="alert"
          >
            {error}
            {loadFailed && (
              <button type="button" className="small-secondary agenda-retry" onClick={() => void loadAgenda()}>
                Reintentar
              </button>
            )}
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
                  Nueva sesión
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
                    borderRadius: 'var(--radius-sm)',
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
                    borderRadius: 'var(--radius-sm)',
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

        <section className="week" aria-label={`Semana del ${weekLabel}`} aria-busy={loading}>
          {days.map((day) => {
            const daySessions = sessionsForDay(day);
            const isToday = sameDay(day, now);
            const dayStatus = loading
              ? 'Cargando…'
              : loadFailed
                ? 'Sin datos'
                : daySessions.length === 0
                  ? 'Sin sesiones'
                  : plural(daySessions.length, 'sesión', 'sesiones');
            // La línea de la hora actual va antes de la primera cita que aún no ha empezado.
            const nowIndex = isToday
              ? daySessions.findIndex((session) => new Date(session.startsAt).getTime() > now.getTime())
              : -2;
            const nowLine = (
              <div key="now" className="now-line" aria-hidden="true">
                {now.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' })}
              </div>
            );

            return (
              <article
                key={day.toISOString()}
                className={`day${isToday ? ' is-today' : ''}`}
                aria-current={isToday ? 'date' : undefined}
              >
                <header className="day-head">
                  <span className="day-dow">
                    {day.toLocaleDateString('es-ES', { weekday: 'short' }).replace('.', '')}
                  </span>
                  <span className="day-num">{day.getDate()}</span>
                  {isToday && <span className="today-pill">Hoy</span>}
                  {/* Día vacío: en la vista de semana el texto queda solo para lectores de pantalla (no se repite siete veces). */}
                  <small className={!loading && !loadFailed && daySessions.length === 0 ? 'day-empty' : undefined}>{dayStatus}</small>
                </header>

                <div className="day-body">
                  {!loading && !loadFailed && (
                    <>
                      {daySessions.map((session, index) => (
                        <div key={session.id} className="day-slot">
                          {index === nowIndex && nowLine}
                          {renderSession(session)}
                        </div>
                      ))}
                      {isToday && nowIndex === -1 && nowLine}
                    </>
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