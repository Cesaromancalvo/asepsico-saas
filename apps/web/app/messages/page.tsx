'use client';

import Link from 'next/link';
import { FormEvent, useEffect, useMemo, useState } from 'react';
import { api } from '../../lib/api';
import { fetchPatientClinicalAccess, isForbidden, isStaffWithProcessAccess, processLabel, therapistName, useViewer } from '../../lib/clinical';
import Sidebar from '../../components/Sidebar';
import { patientHref } from '@/lib/routes';
import { describeConversation } from '@/lib/conversation-row';
import { formatShortDateTime } from '@/lib/date-format';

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
  messages: Array<{ id: string; body: string; senderType: 'PROFESSIONAL' | 'PATIENT'; createdAt: string; attachmentName?: string }>;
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

export default function MessagesPage() {
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [selectedId, setSelectedId] = useState<string>('');
  const [thread, setThread] = useState<Thread | null>(null);
  // Profesional del paciente de una conversación sin acceso (dato administrativo de la ficha).
  const [professional, setProfessional] = useState<{ patientId: string; name: string } | null>(null);
  const [search, setSearch] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [loadingList, setLoadingList] = useState(true);
  const [loadingThread, setLoadingThread] = useState(false);
  // Conversación en la que el usuario ha pedido ver sus mensajes de un tratamiento anterior.
  const [historyRequested, setHistoryRequested] = useState('');
  const viewer = useViewer();

  async function loadList(q = '') {
    const rows = await api<Conversation[]>(`/messages${q ? `?q=${encodeURIComponent(q)}` : ''}`);
    setConversations(rows);
    setSelectedId((current) => current || rows[0]?.id || '');
    return rows;
  }

  async function loadThread(id: string) {
    if (!id) return;
    setLoadingThread(true);
    try {
      setThread(await api<Thread>(`/messages/${id}`));
    } finally {
      setLoadingThread(false);
    }
  }

  const canUseMessages = viewer !== null && isStaffWithProcessAccess(viewer.role);

  useEffect(() => {
    // Se espera a saber quién es: un ASSISTANT no entra en la mensajería clínica y no se le pide
    // nada a la API (evita un 403 auditado por visita).
    if (!viewer) return;
    if (!canUseMessages) { setLoadingList(false); return; }
    const patientId = new URLSearchParams(window.location.search).get('patientId');
    (async () => {
      let openedId = '';
      // Abrir (o crear) la conversación solo si le trata; si no, se muestra la existente con metadatos.
      if (patientId && (await fetchPatientClinicalAccess(patientId)).treating) {
        try {
          const conversation = await api<Conversation>(`/patients/${patientId}/conversation`, { method: 'POST' });
          openedId = conversation.id;
        } catch (err) {
          // 403: no trata al paciente. Se muestra su conversación (si existe) solo con metadatos.
          if (!isForbidden(err)) throw err;
        }
      }
      const rows = await loadList();
      const target = openedId || (patientId ? rows.find((row) => row.patient.id === patientId)?.id : '') || '';
      if (target) setSelectedId(target);
    })()
      .catch((e) => setError(e instanceof Error ? e.message : 'No se pudieron cargar los mensajes'))
      .finally(() => setLoadingList(false));
  }, [viewer, canUseMessages]);

  const selected = useMemo(() => conversations.find((c) => c.id === selectedId), [conversations, selectedId]);
  const metadataOnly = selected?.canReadMessages === false && historyRequested !== selectedId;

  async function openOwnHistory() {
    if (!selectedId) return;
    setError('');
    try {
      setHistoryRequested(selectedId);
      await loadThread(selectedId);
    } catch (err) {
      setHistoryRequested('');
      setError(isForbidden(err) ? 'No hay mensajes tuyos con este paciente.' : err instanceof Error ? err.message : 'No se pudo cargar la conversación');
    }
  }

  useEffect(() => {
    setThread(null);
    if (!selectedId || !selected) return;
    if (metadataOnly) {
      // No se pide el hilo: la API respondería 403 (y lo auditaría). Solo el profesional, de la ficha.
      if (professional?.patientId === selected.patient.id) return;
      api<PatientSummary>(`/patients/${selected.patient.id}`)
        .then((patient) => setProfessional({ patientId: selected.patient.id, name: professionalFrom(patient) }))
        .catch(() => setProfessional({ patientId: selected.patient.id, name: 'No disponible' }));
      return;
    }
    if (historyRequested === selectedId) return; // ya lo cargó openOwnHistory
    loadThread(selectedId).catch((e) => setError(e instanceof Error ? e.message : 'No se pudo cargar la conversación'));
  }, [selectedId, selected?.canReadMessages, metadataOnly]);

  async function send(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!selectedId) return;
    const form = e.currentTarget;
    const fd = new FormData(form);
    const body = String(fd.get('body') || '').trim();
    if (!body) return;
    setBusy(true); setError('');
    try {
      await api(`/messages/${selectedId}`, { method: 'POST', body: JSON.stringify({ body }) });
      form.reset();
      await Promise.all([loadThread(selectedId), loadList(search)]);
    } catch (e) { setError(e instanceof Error ? e.message : 'No se pudo enviar el mensaje'); }
    finally { setBusy(false); }
  }

  async function updateConversation(patch: Record<string, unknown>) {
    if (!selectedId) return;
    setBusy(true); setError('');
    try {
      await api(`/messages/${selectedId}`, { method: 'PATCH', body: JSON.stringify(patch) });
      await Promise.all([loadThread(selectedId), loadList(search)]);
    } catch (e) { setError(e instanceof Error ? e.message : 'No se pudo actualizar la conversación'); }
    finally { setBusy(false); }
  }

  const readOnly = thread?.readOnly === true;

  return (
    <div className="app-layout">
      <Sidebar />
      <main className="messages-page">
        <header className="page-header">
          <div><span className="eyebrow">Continuidad entre sesiones</span><h1>Mensajes</h1><p>Comunicación asíncrona y estructurada. No es un canal de urgencias.</p></div>
        </header>
        {error && <div className="agenda-error" role="alert">{error}</div>}
        {viewer && !canUseMessages ? (
          <div className="e1-notice info" role="note"><div><strong>Mensajería reservada al equipo clínico</strong><p>Los mensajes con pacientes solo los gestionan sus profesionales. Si un paciente necesita algo administrativo (citas, cobros), consúltalo con su terapeuta.</p></div></div>
        ) : (
        <section className="messages-layout">
          <aside className="messages-list" aria-label="Conversaciones">
            <label className="field">Buscar paciente<input value={search} onChange={e => { setSearch(e.target.value); loadList(e.target.value).catch(err => setError(err.message)); }} placeholder="Nombre o apellidos" /></label>
            {loadingList && <p className="muted" role="status">Cargando conversaciones…</p>}
            {conversations.map(c => <button key={c.id} type="button" aria-current={selectedId === c.id ? 'true' : undefined} className={`conversation-row ${selectedId === c.id ? 'active' : ''}`} onClick={() => setSelectedId(c.id)}>
              <strong>{c.patient.firstName} {c.patient.lastName}</strong>
              <ConversationInfo row={c} />
            </button>)}
            {!loadingList && !conversations.length && <div className="empty-state"><strong>No hay conversaciones</strong><p>Las conversaciones se crean desde la ficha del paciente.</p></div>}
          </aside>
          <article className="message-thread" aria-live="polite">
            {selected && metadataOnly ? <>
              <header className="thread-header"><div><h2><Link href={patientHref(selected.patient.id)}>{selected.patient.firstName} {selected.patient.lastName}</Link></h2><p>Solo datos de gestión de la conversación</p></div></header>
              <div className="e1-notice info" role="note"><div><strong>Solo su terapeuta puede leer los mensajes</strong><p>Puedes ver que la conversación existe, su estado y su última actividad, pero no su contenido.</p></div></div>
              <dl className="e1-meta">
                <div><dt>Profesional</dt><dd>{professional?.patientId === selected.patient.id ? professional.name : 'Cargando…'}</dd></div>
                <div><dt>Estado</dt><dd>{STATUS_LABEL[selected.status]}</dd></div>
                <div><dt>Última actividad</dt><dd>{formatDateTime(selected.lastActivityAt ?? selected.updatedAt)}</dd></div>
              </dl>
              {viewer?.isClinician && <div className="e1-actions"><p className="muted" style={{ margin: 0 }}>¿Atendiste antes a este paciente? Puedes consultar los mensajes de tu tratamiento, en solo lectura.</p><button type="button" className="button secondary" onClick={openOwnHistory}>Ver mis mensajes anteriores</button></div>}
            </> : !thread ? <div className="empty-state"><strong>{loadingThread ? 'Cargando conversación…' : 'Selecciona una conversación'}</strong>{!loadingThread && <p>Aquí verás el historial completo.</p>}</div> : <>
              <header className="thread-header"><div><h2><Link href={patientHref(thread.patient.id)}>{thread.patient.firstName} {thread.patient.lastName}</Link></h2><p>{thread.status === 'OPEN' ? 'Conversación abierta' : 'Conversación cerrada'} · {thread.patientCanReply ? 'El paciente puede responder' : 'Respuestas del paciente bloqueadas'}</p></div>{!readOnly && <div className="thread-actions">
                <button className="button secondary" disabled={busy} onClick={() => updateConversation({ patientCanReply: !thread.patientCanReply })}>{thread.patientCanReply ? 'Bloquear respuestas' : 'Permitir respuestas'}</button>
                <button className="button secondary" disabled={busy} onClick={() => updateConversation({ status: thread.status === 'OPEN' ? 'CLOSED' : 'OPEN' })}>{thread.status === 'OPEN' ? 'Cerrar conversación' : 'Reabrir conversación'}</button>
                <button className="button secondary" disabled={busy} onClick={() => { if (window.confirm('La conversación dejará de aparecer en la bandeja, pero conservará su historial. ¿Archivar?')) updateConversation({ status: 'ARCHIVED' }).then(() => { setThread(null); setSelectedId(''); loadList(search); }); }}>Archivar</button>
              </div>}</header>
              {readOnly && <div className="e1-notice" role="note"><div><strong>Solo lectura</strong><p>Tu proceso con este paciente ya no está activo: ves los mensajes de cuando le atendías, pero no puedes escribir ni gestionar la conversación.</p></div></div>}
              <div className="urgent-boundary"><strong>Importante:</strong> este canal no sustituye la atención urgente. Ante una emergencia, utiliza los recursos asistenciales correspondientes.</div>
              <div className="message-stream">{thread.messages.map(m => <div key={m.id} className={`message-bubble ${m.senderType === 'PROFESSIONAL' ? 'professional' : 'patient'}`}><span>{m.senderType === 'PROFESSIONAL' ? 'Profesional' : 'Paciente'}</span><p>{m.body}</p><small><time dateTime={m.createdAt}>{formatDateTime(m.createdAt)}</time></small></div>)}{!thread.messages.length && <p className="muted">Todavía no hay mensajes.</p>}</div>
              {!readOnly && <form className="message-composer" onSubmit={send}><label className="field">Nuevo mensaje<textarea name="body" maxLength={4000} rows={4} placeholder="Escribe una indicación breve y clara…" disabled={thread.status !== 'OPEN'} required /></label><div><small>No incluyas información innecesaria en notificaciones externas.</small><button className="button primary" disabled={busy || thread.status !== 'OPEN'}>{busy ? 'Enviando…' : 'Enviar mensaje'}</button></div></form>}
            </>}
          </article>
        </section>
        )}
      </main>
    </div>
  );
}
