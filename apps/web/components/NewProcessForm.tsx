'use client';

import Link from 'next/link';
import { FormEvent, useEffect, useId, useRef, useState } from 'react';
import { api } from '@/lib/api';
import { isAdminRole, Viewer } from '@/lib/clinical';
import { FOREIGN_HISTORY_MESSAGE, isForeignHistoryDenied, isOpeningReasonRequired, type ProcessOpeningReasonCode } from '@/lib/exceptional-access';
import { PROCESS_LIMITS } from '@/lib/text-length';
import LimitedTextarea, { LimitedInput } from './LimitedTextarea';
import { OpeningReasonFieldset } from './OpeningReasonPicker';

type Clinician = { userId: string; firstName: string | null; lastName: string | null; email: string | null; isClinician: boolean };

type Props = {
  patientId: string;
  viewer: Viewer;
  heading?: string;
  submitLabel?: string;
  /** Motivo de consulta ya registrado (solo si la API lo ha servido al usuario). */
  initialReason?: string | null;
  /** Pregunta previa (p. ej. confirmar). Si devuelve false no se hace nada. */
  confirm?: () => boolean;
  /**
   * Se ejecuta SOLO si el proceso nuevo se creó bien (p. ej. cerrar el anterior). Así, si la
   * creación falla, el paciente no se queda sin proceso. Si este paso falla, se informa.
   */
  afterCreate?: (created: { id: string }) => Promise<void>;
  onCreated: (process: { id: string }) => void | Promise<void>;
  onCancel?: () => void;
};

function clinicianName(member: Clinician) {
  return [member.firstName, member.lastName].filter(Boolean).join(' ').trim() || member.email || 'Profesional';
}

/**
 * Abrir un proceso clínico. OWNER/ADMIN eligen al profesional responsable entre quienes atienden
 * pacientes; un terapeuta solo puede abrirlo a su nombre. El contenido clínico (motivo y
 * objetivos) solo se pide cuando el proceso es del propio usuario y atiende pacientes: abrirlo a
 * nombre de otro es una operación administrativa y la API rechazaría ese contenido (403).
 *
 * H6 (historia ajena): el alta se envía siempre primero SIN motivo. Si la API responde 400
 * OPENING_REASON_REQUIRED (OWNER/ADMIN), aparece el selector de motivo y se reenvía con él; si
 * responde 403 PATIENT_HAS_FOREIGN_HISTORY (THERAPIST), se explica que lo abre la dirección.
 */
export default function NewProcessForm({ patientId, viewer, heading = 'Abrir proceso clínico', submitLabel = 'Crear proceso', initialReason, confirm, afterCreate, onCreated, onCancel }: Props) {
  const ids = useId();
  const isAdmin = isAdminRole(viewer.role);
  const [clinicians, setClinicians] = useState<Clinician[] | null>(isAdmin ? null : []);
  const [therapistId, setTherapistId] = useState<string>(viewer.userId ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // H6: la API ha pedido el motivo de apertura (paciente con historia de otro profesional).
  const [needsOpeningReason, setNeedsOpeningReason] = useState(false);
  const [openingReason, setOpeningReason] = useState<ProcessOpeningReasonCode | ''>('');
  const [openingError, setOpeningError] = useState('');
  const [foreignDenied, setForeignDenied] = useState(false);
  const openingFirstRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!isAdmin) return;
    let cancelled = false;
    api<Clinician[]>('/workspace-members')
      .then((members) => {
        if (cancelled) return;
        const list = members.filter((member) => member.isClinician);
        setClinicians(list);
        setTherapistId((current) => (list.some((m) => m.userId === current) ? current : list[0]?.userId ?? ''));
      })
      .catch((err) => {
        if (!cancelled) {
          setClinicians([]);
          setError(err instanceof Error ? err.message : 'No se pudo cargar el equipo');
        }
      });
    return () => {
      cancelled = true;
    };
  }, [isAdmin]);

  const ownProcess = isAdmin ? Boolean(viewer.userId) && therapistId === viewer.userId : true;
  const canWriteClinical = ownProcess && viewer.isClinician;
  const noClinicians = isAdmin && clinicians !== null && clinicians.length === 0;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    if (isAdmin && !therapistId) {
      setError('Elige el profesional responsable del proceso.');
      return;
    }
    if (needsOpeningReason && !openingReason) {
      setOpeningError('Elige el motivo de apertura.');
      openingFirstRef.current?.focus();
      return;
    }
    if (confirm && !confirm()) return;
    setBusy(true);
    setError('');
    setOpeningError('');
    setForeignDenied(false);
    try {
      const reason = canWriteClinical ? String(data.get('consultationReason') ?? '').trim() : '';
      const goals = canWriteClinical ? String(data.get('goals') ?? '').trim() : '';
      const created = await api<{ id: string }>('/clinical-processes', {
        method: 'POST',
        body: JSON.stringify({
          patientId,
          ...(isAdmin ? { therapistId } : {}),
          title: String(data.get('title') ?? '').trim() || 'Proceso de intervención',
          ...(reason ? { consultationReason: reason } : {}),
          ...(goals ? { goals } : {}),
          modality: data.get('modality') || 'IN_PERSON',
          frequency: String(data.get('frequency') ?? '').trim() || undefined,
          ...(needsOpeningReason && openingReason ? { openingReasonCode: openingReason } : {}),
        }),
      });
      if (afterCreate) {
        try {
          await afterCreate(created);
        } catch (err) {
          setError(`El proceso nuevo se ha creado, pero no se pudo completar el paso siguiente: ${err instanceof Error ? err.message : 'error desconocido'}. Revísalo antes de continuar.`);
          return;
        }
      }
      form.reset();
      setNeedsOpeningReason(false);
      setOpeningReason('');
      await onCreated(created);
    } catch (err) {
      if (isOpeningReasonRequired(err)) {
        // No se ha creado nada: se muestra el selector y se espera a que elija y vuelva a enviar.
        setNeedsOpeningReason(true);
        requestAnimationFrame(() => openingFirstRef.current?.focus());
        return;
      }
      if (isForeignHistoryDenied(err)) {
        setForeignDenied(true);
        return;
      }
      setError(err instanceof Error ? err.message : 'No se pudo crear el proceso');
    } finally {
      setBusy(false);
    }
  }

  if (noClinicians) {
    return (
      <div className="e1-notice" role="note">
        <div>
          <strong>Nadie del equipo atiende pacientes todavía</strong>
          <p>Para abrir un proceso, marca en <Link href="/settings/team">Equipo</Link> quién atiende pacientes.</p>
        </div>
      </div>
    );
  }

  return (
    <form onSubmit={submit} className="e1-form" aria-labelledby={`${ids}-heading`}>
      <h3 id={`${ids}-heading`}>{heading}</h3>
      {isAdmin && (
        <label className="field">
          Profesional responsable
          <select value={therapistId} onChange={(event) => setTherapistId(event.target.value)} disabled={clinicians === null} required>
            {clinicians === null && <option value="">Cargando equipo…</option>}
            {(clinicians ?? []).map((member) => (
              <option key={member.userId} value={member.userId}>
                {clinicianName(member)}{member.userId === viewer.userId ? ' (tú)' : ''}
              </option>
            ))}
          </select>
        </label>
      )}
      <label className="field">
        Nombre del proceso
        <LimitedInput name="title" required minLength={2} limit={PROCESS_LIMITS.title} defaultValue="Proceso de intervención individual" aria-describedby={`${ids}-title-hint`} />
        <small id={`${ids}-title-hint`} className="muted">Evita datos clínicos en el nombre: se muestra en vistas generales.</small>
      </label>
      {canWriteClinical ? (
        <>
          <label className="field">
            Motivo de consulta
            <LimitedTextarea key={`reason-${initialReason ?? ''}`} name="consultationReason" rows={2} limit={PROCESS_LIMITS.consultationReason} defaultValue={initialReason ?? ''} placeholder="Describe el motivo principal de consulta" />
          </label>
          <label className="field">
            Objetivos iniciales
            <LimitedTextarea name="goals" rows={3} limit={PROCESS_LIMITS.goals} />
          </label>
        </>
      ) : (
        <p className="muted">El motivo de consulta y los objetivos los registrará el profesional responsable.</p>
      )}
      <label className="field">
        Modalidad
        <select name="modality" defaultValue="IN_PERSON">
          <option value="IN_PERSON">Presencial</option>
          <option value="ONLINE">Online</option>
          <option value="HYBRID">Híbrida</option>
        </select>
      </label>
      <label className="field">
        Frecuencia
        <LimitedInput name="frequency" limit={PROCESS_LIMITS.frequency} placeholder="Ej. Semanal" />
      </label>
      {needsOpeningReason && (
        <OpeningReasonFieldset
          value={openingReason}
          onChange={(value) => { setOpeningReason(value); setOpeningError(''); }}
          error={openingError}
          disabled={busy}
          firstOptionRef={openingFirstRef}
        />
      )}
      {foreignDenied && (
        <div className="e1-notice" role="alert">
          <div>
            <strong>No puedes abrir este proceso</strong>
            <p>{FOREIGN_HISTORY_MESSAGE}</p>
          </div>
        </div>
      )}
      {error && <p className="error" role="alert">{error}</p>}
      <div className="e1-actions">
        <button className="button" type="submit" disabled={busy || foreignDenied || (isAdmin && clinicians === null)}>{busy ? 'Guardando…' : needsOpeningReason ? `${submitLabel} con este motivo` : submitLabel}</button>
        {onCancel && <button className="button secondary" type="button" onClick={onCancel} disabled={busy}>Cancelar</button>}
      </div>
    </form>
  );
}
