'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { FormEvent, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { api, ApiError, apiErrorCode } from '../../lib/api';
import { fetchPatientClinicalAccess, isForbidden, isStaffWithProcessAccess, processLabel, therapistName, useViewer } from '../../lib/clinical';
import Sidebar from '../../components/Sidebar';
import { patientHref, queryId } from '@/lib/routes';
import { describeConversation } from '@/lib/conversation-row';
import { formatShortDateTime } from '@/lib/date-format';
import { useLatestRequest } from '@/lib/latest-request';
import { endAttempt, forgetLandedKey, LANDED, LANDED_EARLIER, MAYBE_STALE, REPEAT_IS_SAFE, sendKeyHeader, type SendKeys } from '@/lib/send-key';

type Conversation = {
  id: string;
  status: 'OPEN' | 'CLOSED' | 'ARCHIVED';
  patientCanReply: boolean;
  updatedAt: string;
  lastActivityAt?: string;
  patient: { id: string; firstName: string; lastName: string };
  // Último mensaje, sin usar su texto. Puede faltar: ver lib/conversation-row.ts.
  messages?: Array<{ senderType?: string; createdAt?: string }>;
  // E1: último mensaje y no leídos solo si trata al paciente. Si no, solo metadatos.
  canReadMessages?: boolean;
  unreadCount: number | null;
};

type Thread = Omit<Conversation, 'messages' | 'canReadMessages' | 'unreadCount'> & {
  /** Autor de un proceso ya no activo: lee lo suyo, pero no escribe ni gestiona. */
  readOnly?: boolean;
  messages: Array<{ id: string; body: string; senderType: 'PROFESSIONAL' | 'PATIENT'; senderUserId?: string | null; createdAt: string; attachmentName?: string; /** Como estaba antes de abrirla: la API los marca como leídos al darlos. */ readByProfessionalAt?: string | null }>;
};

type ProcessRef = { status?: string | null; therapist?: { firstName: string; lastName: string } | null };
// GET /patients/:id (vista administrativa): el profesional sale de sus procesos, no de los mensajes.
type PatientSummary = { summary?: { therapist?: ProcessRef['therapist']; allProcesses?: ProcessRef[] } };

/**
 * Profesional de la conversación para quien solo ve metadatos. La bandeja no lo trae (pendiente
 * de API: añadir el profesional del proceso activo a la fila); se toma de la ficha: el del proceso
 * activo o, si no lo hay, el del último proceso indicando su estado.
 */
function professionalFrom(patient: PatientSummary): string {
  if (patient.summary?.therapist) return therapistName(patient.summary.therapist);
  const last = patient.summary?.allProcesses?.find((process) => process.therapist);
  if (last?.therapist) return `${therapistName(last.therapist)} (${processLabel({ status: last.status }).toLowerCase()})`;
  return 'Sin profesional asignado';
}

/** Hasta este ancho se ve la lista o la conversación, no las dos. El mismo corte que en globals.css. */
const ONE_PANE = '(max-width: 900px)';
const onePane = () => Boolean(window.matchMedia?.(ONE_PANE).matches);

/**
 * En el móvil, elegir una conversación añade una entrada al historial para que «atrás» vuelva a la lista. Solo
 * guarda su identificador, y fuera de la dirección: nunca el nombre ni lo escrito.
 */
function historyConversation(): string {
  const id = (window.history?.state as { conversation?: unknown } | null | undefined)?.conversation;
  return typeof id === 'string' ? id : '';
}

/** Quien ya está en otro sitio de la pantalla (un menú, un aviso) no pierde el foco. */
function focusIsFree(list: HTMLElement | null) {
  const active = document.activeElement;
  return !active || active === document.body || Boolean(list?.contains(active)) || !active.getClientRects().length;
}

/**
 * Lleva a la vista el primer mensaje del paciente sin leer o, si no hay, el último, sin mover el foco: abrir la
 * conversación los da todos por leídos y uno nuevo no debe quedarse fuera de la pantalla.
 */
function showNewest(stream: HTMLElement | null, title: HTMLElement | null, messages: Thread['messages']) {
  const unread = messages.findIndex((message) => message.senderType === 'PATIENT' && message.readByProfessionalAt === null);
  const target = stream?.children[unread < 0 ? messages.length - 1 : unread];
  if (!stream || !target) return;
  if (!onePane()) { stream.scrollTop += target.getBoundingClientRect().top - stream.getBoundingClientRect().top - 8; return; }
  // Entre el nombre, fijo arriba, y la barra de abajo (96). Como mucho se llega al final de la página.
  const { top, bottom } = target.getBoundingClientRect();
  if (bottom > window.innerHeight - 96 || top < (title?.getBoundingClientRect().bottom ?? 0)) target.scrollIntoView({ block: 'start', behavior: 'instant' });
}

const STATUS_LABEL: Record<Conversation['status'], string> = { OPEN: 'Abierta', CLOSED: 'Cerrada', ARCHIVED: 'Archivada' };

// Mismo formato en la lista, en los metadatos y en cada mensaje: «25 oct 2026, 22:03».
const formatDateTime = (value?: string | null) => formatShortDateTime(value);

function ConversationInfo({ row }: { row: Conversation }) {
  const { who, when, unread } = describeConversation(row);
  return <>
    {unread && <b className="conversation-unread">{unread}</b>}
    {who && <span>{who}</span>}
    <small>{STATUS_LABEL[row.status]} · {when}</small>
  </>;
}

// Export estático: useSearchParams() exige un <Suspense> por encima.
export default function MessagesPage() {
  return <Suspense fallback={null}><Messages /></Suspense>;
}

function Messages() {
  // «?patientId=» de la ficha o de un aviso. Se sigue también si cambia con la pantalla ya abierta.
  const requestedPatientId = queryId(useSearchParams().get('patientId'));
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [selectedId, setSelectedId] = useState<string>('');
  // Último hilo recibido. Solo se enseña si es el de la conversación elegida (ver `thread`).
  const [loaded, setLoaded] = useState<Thread | null>(null);
  const [failedId, setFailedId] = useState('');
  // Texto sin enviar de cada conversación: no pasa de un paciente a otro. Solo en memoria.
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  // Profesional del paciente de una conversación sin acceso (dato administrativo de la ficha).
  const [professional, setProfessional] = useState<{ patientId: string; name: string } | null>(null);
  const [search, setSearch] = useState('');
  const [error, setError] = useState('');
  /** Fallo al escribir: junto a los botones si se ve esa conversación; si no, arriba y diciendo de quién es (`away`). */
  const [threadError, setThreadError] = useState<{ id: string; at: 'send' | 'actions'; text: string; away: string } | null>(null);
  /** El envío que quedó sin confirmar ya está en el hilo. */
  const [landed, setLanded] = useState<{ id: string; text: string } | null>(null);
  /** La conversación del paciente pedido en la dirección está archivada: no sale en la bandeja ni se puede leer. */
  const [archived, setArchived] = useState<{ id: string; patientId: string } | null>(null);
  const [reopenError, setReopenError] = useState('');
  /** Conversación con un envío o un cambio en curso. */
  const [busyId, setBusyId] = useState('');
  const [loadingList, setLoadingList] = useState(true);
  // Conversación en la que el usuario ha pedido ver sus mensajes de un tratamiento anterior.
  const [historyRequested, setHistoryRequested] = useState('');
  const viewer = useViewer();

  const entered = useRef(false);
  const beginList = useLatestRequest();
  const beginThread = useLatestRequest();
  // Lo que hay ahora en pantalla, para lo que termina después de un cambio.
  const now = useRef({ selectedId, search, conversations, drafts });
  now.current = { selectedId, search, conversations, drafts };
  // Para llevar el foco a la conversación o a la lista cuando solo cabe una de las dos (ver `ONE_PANE`).
  const listRef = useRef<HTMLElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const streamRef = useRef<HTMLDivElement>(null);
  const shownPane = useRef('');
  /** Se acaba de abrir una conversación y aún no se ha colocado. */
  const arriving = useRef(false);
  /** Mensajes que había la última vez: si llegan más (al enviar, al recargar), también se llevan a la vista. */
  const shownCount = useRef(0);

  /**
   * Pide la lista con la búsqueda actual. No abre ninguna conversación: abrirla la marca como leída. Con
   * `closeMissing`, si la abierta ya no está en la lista se cierra, para que no se vuelva a pedir sola después:
   * al buscar y también al recargar tras un cambio, porque esa recarga sustituye a la búsqueda en curso.
   */
  async function loadList(q = now.current.search, closeMissing = false) {
    const isLatest = beginList();
    let rows: Conversation[];
    try {
      rows = await api<Conversation[]>(`/messages${q ? `?q=${encodeURIComponent(q)}` : ''}`);
    } catch (err) {
      if (!isLatest()) return [];
      throw err;
    }
    if (!isLatest()) return rows;
    setConversations(rows);
    if (closeMissing) setSelectedId((current) => (rows.some((row) => row.id === current) ? current : ''));
    return rows;
  }

  /** Pide el hilo solo si es el que se está viendo: al leerlo, la API marca sus mensajes como leídos. Con `quiet`, si falla no se dice ni se sale de la pantalla: devuelve `false`. */
  async function loadThread(id: string, quiet = false): Promise<boolean> {
    if (!id || id !== now.current.selectedId) return true;
    const isLatest = beginThread();
    if (!quiet) setFailedId('');
    try {
      const next = await api<Thread>(`/messages/${id}`, {}, { background: quiet });
      // La API los acaba de marcar como leídos: la fila deja de contarlos sin esperar a recargar la lista.
      // Con un tratamiento anterior (`readOnly`) la API no marca nada.
      if (!next.readOnly) setConversations((current) => current.map((row) => (row.id === id && row.unreadCount ? { ...row, unreadCount: 0 } : row)));
      if (!isLatest()) return true;
      const typed = forgetLandedKey(sendKeys.current, id, next.messages.filter((m) => m.senderType === 'PROFESSIONAL' && m.senderUserId === viewer?.userId));
      if (typed !== undefined) {
        // Solo se vacía si sigue siendo, letra por letra, lo que se envió.
        setLanded({ id, text: now.current.drafts[id] === typed || !now.current.drafts[id] ? LANDED : LANDED_EARLIER });
        setDrafts((current) => (current[id] === typed ? { ...current, [id]: '' } : current));
        setThreadError((current) => (current?.id === id && current.at === 'send' ? null : current));
      }
      setLoaded(next);
      return true;
    } catch (err) {
      if (quiet || !isLatest() || id !== now.current.selectedId) return false;
      setFailedId(id);
      if (historyRequested === id) {
        setHistoryRequested('');
        if (isForbidden(err)) { setError('No hay mensajes tuyos con este paciente.'); return false; }
      }
      setError(err instanceof Error ? err.message : 'No se pudo cargar la conversación');
      return false;
    }
  }

  const canUseMessages = viewer !== null && isStaffWithProcessAccess(viewer.role);

  useEffect(() => {
    // Se espera a saber quién es: un ASSISTANT no entra en la mensajería clínica y no se le pide
    // nada a la API (evita un 403 auditado por visita).
    if (!viewer) return;
    if (!canUseMessages) { setLoadingList(false); return; }
    const patientId = requestedPatientId;
    // Se ha quitado al paciente de la dirección (al buscar o al elegir): lo que hay en pantalla ya vale.
    if (!patientId && entered.current) return;
    let cancelled = false;
    (async () => {
      let openedId = '';
      let archivedId = '';
      if (patientId) {
        // Se busque lo que se busque, un aviso o la ficha abren a su paciente: la búsqueda lo dejaría fuera.
        setSearch('');
        setArchived(null); setReopenError('');
      }
      // Abrir (o crear) la conversación solo si le trata; si no, se muestra la existente con metadatos.
      if (patientId && (await fetchPatientClinicalAccess(patientId)).treating) {
        try {
          const conversation = await api<Conversation>(`/patients/${patientId}/conversation`, { method: 'POST' });
          if (conversation.status === 'ARCHIVED') archivedId = conversation.id;
          else openedId = conversation.id;
        } catch (err) {
          // 403: no trata al paciente. Se muestra su conversación (si existe) solo con metadatos.
          if (!isForbidden(err)) throw err;
        }
      }
      if (cancelled) return;
      if (patientId && archivedId) {
        // Ni se abre otra en su lugar: quien viene de la ficha de Ana no debe encontrarse con Berta.
        setSelectedId('');
        setArchived({ id: archivedId, patientId });
        await loadList();
        entered.current = true;
        return;
      }
      const rows = await loadList();
      if (cancelled) return;
      entered.current = true;
      // Sin paciente en la dirección, la que se estaba viendo si se vuelve aquí con «atrás».
      const target = openedId || rows.find((row) => (patientId ? row.patient.id === patientId : row.id === historyConversation()))?.id || '';
      if (target || patientId) setSelectedId(target); // sin conversación suya, tampoco se queda a la vista la de otro
    })()
      .catch((e) => { if (!cancelled) setError(e instanceof Error ? e.message : 'No se pudieron cargar los mensajes'); })
      .finally(() => { if (!cancelled) setLoadingList(false); });
    return () => { cancelled = true; };
  }, [viewer, canUseMessages, requestedPatientId]);

  // «Atrás» y «adelante» entre la lista y la conversación. Si llevan a otra pantalla, o a un paciente pedido en la
  // dirección, aquí no hay nada que hacer.
  useEffect(() => {
    const onTraverse = () => {
      if (window.location.search || !/^\/messages\/?$/.test(window.location.pathname)) return;
      const id = historyConversation();
      if (!id && !onePane()) return;
      const target = now.current.conversations.some((row) => row.id === id) ? id : '';
      if (id && !target) window.history.replaceState(null, '', window.location.pathname);
      setError(''); setThreadError(null); setArchived(null);
      setSelectedId(target);
    };
    window.addEventListener('popstate', onTraverse);
    return () => window.removeEventListener('popstate', onTraverse);
  }, []);

  /** La dirección deja de pedir a un paciente: así un aviso suyo posterior vuelve a abrirlo. */
  function forgetRequested() {
    if (requestedPatientId) window.history.replaceState(null, '', window.location.pathname);
  }

  /** Buscar solo cambia la lista: ninguna conversación se abre (ni se marca como leída) sin elegirla. */
  function searchFor(text: string) {
    setSearch(text);
    forgetRequested();
    loadList(text, true).catch((err) => setError(err.message));
  }

  function choose(id: string) {
    if (id !== selectedId) { setError(''); setThreadError(null); }
    setArchived(null);
    setSelectedId(id);
    forgetRequested();
    if (!id) return; // al cerrarla, el historial lo ajusta el efecto de abajo
    if (historyConversation()) window.history.replaceState({ conversation: id }, '', window.location.pathname);
    else if (onePane()) window.history.pushState({ conversation: id }, '', window.location.pathname);
  }

  const selected = useMemo(() => conversations.find((c) => c.id === selectedId), [conversations, selectedId]);
  const metadataOnly = selected?.canReadMessages === false && historyRequested !== selectedId;

  /** Lo que hay abierto: una conversación, el aviso de que está archivada o nada. */
  const pane = selectedId ? `conversation:${selectedId}` : archived ? `archived:${archived.id}` : '';
  /** Se viene de la ficha o de un aviso y aún no se sabe qué conversación es: en el móvil no se enseña antes la lista. */
  const opening = !pane && Boolean(requestedPatientId) && loadingList;

  // Al cambiar de conversación el hilo anterior desaparece en el mismo pintado, no cuando llegue el otro.
  const thread = selected && !metadataOnly && loaded?.id === selectedId ? loaded : null;

  function openOwnHistory() {
    setError('');
    setHistoryRequested(selectedId); // el efecto de abajo pide el hilo
  }

  useEffect(() => {
    if (!selectedId || !selected) return;
    if (metadataOnly) {
      // No se pide el hilo: la API respondería 403 (y lo auditaría). Solo el profesional, de la ficha.
      if (professional?.patientId === selected.patient.id) return;
      api<PatientSummary>(`/patients/${selected.patient.id}`)
        .then((patient) => setProfessional({ patientId: selected.patient.id, name: professionalFrom(patient) }))
        .catch(() => setProfessional({ patientId: selected.patient.id, name: 'No disponible' }));
      return;
    }
    void loadThread(selectedId);
  }, [selectedId, selected?.canReadMessages, metadataOnly]);

  // En el móvil la lista y la conversación se sustituyen: el foco va al nombre del paciente al abrir (en
  // cuanto llega) y vuelve a su fila al cerrar. Con las dos a la vista no se mueve el foco. En ambos casos
  // se llega al mensaje que toca (`showNewest`), con el nombre siempre a la vista (globals.css).
  useEffect(() => {
    const previous = shownPane.current;
    shownPane.current = pane;
    const single = onePane();
    if (previous !== pane) {
      arriving.current = Boolean(pane);
      if (!pane) {
        if (!single) return;
        // Cerrada desde la pantalla (volver, archivar, buscar): su entrada del historial tampoco se queda.
        if (historyConversation()) window.history.back();
        if (!focusIsFree(listRef.current)) return;
        const row = listRef.current?.querySelector<HTMLElement>(`[data-conversation="${previous.replace(/^\w+:/, '')}"]`);
        (row ?? listRef.current)?.focus();
        return;
      }
      if (single) window.scrollTo(0, 0);
      // Copia de una visita anterior: se espera a la nueva, que es la que trae los mensajes sin leer.
      if (thread) { setLoaded(null); return; }
    }
    if (arriving.current && titleRef.current) {
      arriving.current = false;
      shownCount.current = 0;
      if (single && focusIsFree(listRef.current)) titleRef.current.focus({ preventScroll: true });
    }
    if (!thread) return;
    if (thread.messages.length > shownCount.current) showNewest(streamRef.current, titleRef.current, thread.messages);
    shownCount.current = thread.messages.length;
  }, [pane, thread, metadataOnly]);

  // Cierre inmediato: `busyId` no se ve hasta el siguiente pintado y un doble clic llegaría antes.
  const writing = useRef(false);
  const sendKeys = useRef<SendKeys>(new Map());

  /** Escribe en `target`, la conversación que se veía al pulsar, aunque después se elija otra. */
  async function write(target: Thread, init: RequestInit, texts: { failed: string; unconfirmed: string; link: 'a' | 'con'; check: string; at: 'send' | 'actions' }): Promise<{ ok: boolean; code?: string; unconfirmed?: boolean }> {
    if (writing.current) return { ok: false };
    writing.current = true;
    setBusyId(target.id); setError(''); setThreadError(null); setLanded(null);
    try {
      await api(`/messages/${target.id}`, init);
      return { ok: true };
    } catch (e) {
      const who = ` ${texts.link} ${target.patient.firstName} ${target.patient.lastName}`;
      // Solo un rechazo de la API (4xx) asegura que no se guardó. Sin respuesta, o con un fallo del
      // servidor, puede haber llegado: no se afirma ni que sí ni que no.
      const unconfirmed = !(e instanceof ApiError) || e.status >= 500;
      const [text, away] = unconfirmed
        ? [`${texts.unconfirmed}. ${texts.check}`, `${texts.unconfirmed}${who}. ${texts.check}`]
        : [(e as ApiError).message || `${texts.failed}.`, `${texts.failed}${who}. ${(e as ApiError).message}`];
      setThreadError({ id: target.id, at: texts.at, text, away });
      return { ok: false, code: apiErrorCode(e), unconfirmed };
    } finally { writing.current = false; setBusyId(''); }
  }

  async function refresh(id: string) {
    await Promise.all([loadThread(id), loadList(undefined, true)]).catch((e) => setError(e instanceof Error ? e.message : 'No se pudieron cargar los mensajes'));
  }

  async function send(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!thread || writing.current) return; // con otro envío en curso no se toca su clave
    const target = thread;
    const text = drafts[target.id] ?? '';
    const body = text.trim();
    if (!body) return;
    // `patientId` sale del hilo pintado, nunca de la fila elegida: la API rechaza el envío si no es el suyo.
    const result = await write(target, { method: 'POST', headers: sendKeyHeader(sendKeys.current, target.id, body, target.messages), body: JSON.stringify({ body, patientId: target.patient.id }) }, { failed: 'No se ha enviado tu mensaje', unconfirmed: 'No hemos podido confirmar el envío', link: 'a', check: REPEAT_IS_SAFE, at: 'send' });
    if (!result.ok) endAttempt(sendKeys.current, target.id, result.unconfirmed ? text : undefined);
    // Se mira si llegó: si ya está en el hilo, se dice y se vacía la caja.
    if (result.unconfirmed && !(await loadThread(target.id, true))) {
      setThreadError((current) => (current?.id === target.id && current.at === 'send' ? { ...current, text: `${current.text} ${MAYBE_STALE}`, away: `${current.away} ${MAYBE_STALE}` } : current));
    }
    // No se repite solo: se conserva el texto y se vuelve a pedir el hilo para que se vea a quién se escribe.
    if (result.code === 'CONVERSATION_PATIENT_MISMATCH') await refresh(target.id);
    if (!result.ok) return;
    sendKeys.current.delete(target.id);
    setDrafts((current) => (current[target.id] === text ? { ...current, [target.id]: '' } : current));
    await refresh(target.id);
  }

  async function updateConversation(patch: Record<string, unknown>) {
    if (!thread) return;
    const target = thread;
    if (!(await write(target, { method: 'PATCH', body: JSON.stringify(patch) }, { failed: 'No se ha guardado el cambio en la conversación', unconfirmed: 'No hemos podido confirmar el cambio en la conversación', link: 'con', check: 'Compruébala antes de repetirlo.', at: 'actions' })).ok) return;
    if (patch.status === 'ARCHIVED') {
      // Sale de la bandeja: si seguía abierta se cierra; si ya se ve otra, no se toca.
      // Su fila se quita ya, sin esperar a la recarga: si no, el foco iría a una fila a punto de desaparecer.
      setConversations((current) => current.filter((row) => row.id !== target.id));
      setSelectedId((current) => (current === target.id ? '' : current));
      await loadList(undefined, true).catch((e) => setError(e instanceof Error ? e.message : 'No se pudieron cargar los mensajes'));
      return;
    }
    await refresh(target.id);
  }

  /** Solo al pulsarlo: abrir Mensajes desde la ficha no reabre una conversación archivada. */
  async function reopen() {
    if (!archived || writing.current) return;
    const target = archived;
    writing.current = true;
    setBusyId(target.id); setReopenError('');
    try {
      await api(`/messages/${target.id}`, { method: 'PATCH', body: JSON.stringify({ status: 'OPEN' }) });
      await loadList().catch((e) => setError(e instanceof Error ? e.message : 'No se pudieron cargar los mensajes'));
      // Si mientras tanto se ha elegido otra conversación, se queda esa.
      setSelectedId((current) => current || target.id);
      setArchived((current) => (current?.id === target.id ? null : current));
    } catch (e) {
      setReopenError(e instanceof ApiError && e.status < 500 && e.message ? e.message : 'No hemos podido confirmar que se haya reabierto. Vuelve a intentarlo.');
    } finally { writing.current = false; setBusyId(''); }
  }

  const readOnly = thread?.readOnly === true;
  const isOpen = thread?.status === 'OPEN';
  const reserved = viewer !== null && !canUseMessages;

  return (
    <div className="app-layout">
      <Sidebar />
      <main className={`messages-page${!reserved && (pane || opening) ? ' conversation-open' : ''}${opening ? ' conversation-opening' : ''}`}>
        <header className="page-header">
          <div><span className="eyebrow">Continuidad entre sesiones</span><h1>Mensajes</h1><p>Comunicación asíncrona y estructurada. No es un canal de urgencias.</p></div>
        </header>
        {error && <div className="agenda-error" role="alert">{error}</div>}
        {threadError && threadError.id !== thread?.id && <div className="agenda-error" role="alert">{threadError.away}</div>}
        {reserved ? (
          <div className="e1-notice info" role="note"><div><strong>Mensajería reservada al equipo clínico</strong><p>Los mensajes con pacientes solo los gestionan sus profesionales. Si un paciente necesita algo administrativo (citas, cobros), consúltalo con su terapeuta.</p></div></div>
        ) : (
        <section className="messages-layout">
          <aside className="messages-list" aria-label="Conversaciones" ref={listRef} tabIndex={-1}>
            <label className="field">Buscar paciente<input value={search} onChange={e => searchFor(e.target.value)} placeholder="Nombre o apellidos" /></label>
            {loadingList && <p className="muted" role="status">Cargando conversaciones…</p>}
            {conversations.map(c => <button key={c.id} type="button" data-conversation={c.id} aria-current={selectedId === c.id ? 'true' : undefined} className={`conversation-row ${selectedId === c.id ? 'active' : ''}`} onClick={() => choose(c.id)}>
              <strong>{c.patient.firstName} {c.patient.lastName}</strong>
              <ConversationInfo row={c} />
            </button>)}
            {!loadingList && !conversations.length && <div className="empty-state"><strong>No hay conversaciones</strong><p>Las conversaciones se crean desde la ficha del paciente.</p></div>}
          </aside>
          {(pane || opening) && <button type="button" className="thread-back" onClick={() => choose('')}><span aria-hidden="true">←</span> Todas las conversaciones</button>}
          {opening && <p className="thread-opening muted" role="status">Cargando conversación…</p>}
          <article className="message-thread" aria-live="polite">
            {archived && !selectedId ? <div className="empty-state">
              <strong ref={titleRef} tabIndex={-1}>Conversación archivada</strong>
              <p>No aparece en la bandeja, pero conserva su historial. Reábrela para leerla o escribir.</p>
              {reopenError && <p className="agenda-error" role="alert">{reopenError}</p>}
              <button type="button" className="button" disabled={Boolean(busyId)} onClick={() => void reopen()}>{busyId === archived.id ? 'Reabriendo…' : 'Reabrir'}</button>
            </div> : selected && metadataOnly ? <>
              <header className="thread-header"><div><h2 ref={titleRef} tabIndex={-1}><Link href={patientHref(selected.patient.id)}>{selected.patient.firstName} {selected.patient.lastName}</Link></h2><p>Solo datos de gestión de la conversación</p></div></header>
              <div className="e1-notice info" role="note"><div><strong>Solo su terapeuta puede leer los mensajes</strong><p>Puedes ver que la conversación existe, su estado y su última actividad, pero no su contenido.</p></div></div>
              <dl className="e1-meta">
                <div><dt>Profesional</dt><dd>{professional?.patientId === selected.patient.id ? professional.name : 'Cargando…'}</dd></div>
                <div><dt>Estado</dt><dd>{STATUS_LABEL[selected.status]}</dd></div>
                <div><dt>Última actividad</dt><dd>{formatDateTime(selected.lastActivityAt ?? selected.updatedAt)}</dd></div>
              </dl>
              {viewer?.isClinician && <div className="e1-actions"><p className="muted" style={{ margin: 0 }}>¿Atendiste antes a este paciente? Puedes consultar los mensajes de tu tratamiento, en solo lectura.</p><button type="button" className="button secondary" onClick={openOwnHistory}>Ver mis mensajes anteriores</button></div>}
            </> : !thread ? <div className="empty-state"><strong>{selected && failedId !== selectedId ? 'Cargando conversación…' : 'Selecciona una conversación'}</strong>{!(selected && failedId !== selectedId) && <p>Aquí verás el historial completo.</p>}</div> : <>
              <header className="thread-header"><div><h2 ref={titleRef} tabIndex={-1}><Link href={patientHref(thread.patient.id)}>{thread.patient.firstName} {thread.patient.lastName}</Link></h2><p>{!isOpen ? 'Conversación cerrada' : thread.patientCanReply ? 'Conversación abierta · El paciente puede responder' : 'Conversación abierta · Respuestas del paciente bloqueadas'}</p></div>{!readOnly && <div className="thread-actions">
                {isOpen && <button className="button secondary" disabled={Boolean(busyId)} onClick={() => updateConversation({ patientCanReply: !thread.patientCanReply })}>{thread.patientCanReply ? 'Bloquear respuestas' : 'Permitir respuestas'}</button>}
                <button className="button secondary" disabled={Boolean(busyId)} onClick={() => updateConversation({ status: isOpen ? 'CLOSED' : 'OPEN' })}>{isOpen ? 'Cerrar conversación' : 'Reabrir conversación'}</button>
                <button className="button secondary" disabled={Boolean(busyId)} onClick={() => { if (window.confirm('La conversación dejará de aparecer en la bandeja, pero conservará su historial. ¿Archivar?')) void updateConversation({ status: 'ARCHIVED' }); }}>Archivar</button>
              </div>}</header>
              {threadError?.id === thread.id && threadError.at === 'actions' && <div className="agenda-error" role="alert">{threadError.text}</div>}
              {readOnly && <div className="e1-notice" role="note"><div><strong>Solo lectura</strong><p>Tu proceso con este paciente ya no está activo: ves los mensajes de cuando le atendías, pero no puedes escribir ni gestionar la conversación.</p></div></div>}
              <div className="urgent-boundary"><strong>Importante:</strong> este canal no sustituye la atención urgente. Ante una emergencia, utiliza los recursos asistenciales correspondientes.</div>
              <div className="message-stream" ref={streamRef} {...(onePane() ? {} : { tabIndex: 0, role: 'group', 'aria-label': 'Mensajes de la conversación' })}>{thread.messages.map(m => <div key={m.id} className={`message-bubble${m.senderType === 'PROFESSIONAL' ? ' professional' : ''}`}><span>{m.senderType === 'PROFESSIONAL' ? 'Profesional' : 'Paciente'}</span><p>{m.body}</p><small><time dateTime={m.createdAt}>{formatDateTime(m.createdAt)}</time></small></div>)}{!thread.messages.length && <p className="muted">Todavía no hay mensajes.</p>}</div>
              {!readOnly && <form key={thread.id} className="message-composer" onSubmit={send}><label className="field">Nuevo mensaje<textarea name="body" value={drafts[thread.id] ?? ''} onChange={(event) => { const text = event.target.value; setDrafts((current) => ({ ...current, [thread.id]: text })); }} onKeyUp={(event) => { if (event.key === 'Tab') event.currentTarget.scrollIntoView({ block: 'nearest', behavior: 'instant' }); }} maxLength={4000} rows={4} placeholder="Escribe una indicación breve y clara…" disabled={thread.status !== 'OPEN'} required /></label>{threadError?.id === thread.id && threadError.at === 'send' && <p className="agenda-error" role="alert">{threadError.text}</p>}{landed?.id === thread.id && <p className="message-landed" role="status">{landed.text}</p>}<div><small>No incluyas información innecesaria en notificaciones externas.</small><button className="button primary" disabled={Boolean(busyId) || thread.status !== 'OPEN'}>{busyId === thread.id ? 'Enviando…' : 'Enviar mensaje'}</button></div></form>}
            </>}
          </article>
        </section>
        )}
      </main>
    </div>
  );
}
