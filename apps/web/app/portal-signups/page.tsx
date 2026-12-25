'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PortalSignupDecisionContract, SchedulingProfessionalContract } from '@asepsico/contracts';
import Sidebar from '@/components/Sidebar';
import Icon, { EmptyState } from '@/components/Icon';
import SignupRequestCard from '@/components/SignupRequestCard';
import LinkPatientDialog from '@/components/LinkPatientDialog';
import ActivationDialog, { type IssuedCode } from '@/components/ActivationDialog';
import { ApiError } from '@/lib/api';
import { listProfessionals } from '@/lib/booking-client';
import { isAdminRole, isForbidden, useViewer } from '@/lib/clinical';
import { useLatestRequest } from '@/lib/latest-request';
import {
  acceptCreatingPatient, listSignupRequests, rejectSignupRequest, rejectSignupRequests, SignupRequest,
} from '@/lib/portal-signup';
import { patientHref } from '@/lib/routes';

type State = 'loading' | 'ready' | 'error' | 'forbidden';
type Accepted = { code: IssuedCode; name: string; context: string };
/** Aceptada por quien no trata al paciente: la API no da código y la cuenta queda pendiente. */
type Pending = { patientId: string; name: string };

function acceptErrorMessage(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.code === 'PORTAL_SIGNUP_MANUAL_IN_PERSON') return 'Esta persona es menor de edad: no admite alta por QR. Crea su ficha y prepara su cuenta del portal desde ella.';
    if (err.status === 404) return 'Esta solicitud ya no existe: puede que otra persona la haya resuelto o que haya caducado.';
    if (err.status === 409) return err.message || 'La solicitud ya se ha resuelto. Recarga la bandeja.';
    if (err.message) return err.message;
  }
  return 'No se ha podido aceptar la solicitud. Vuelve a intentarlo.';
}

/**
 * Bandeja de solicitudes de alta en el portal (QR fijo de cada profesional). Cada terapeuta ve las
 * suyas; recepción, titular y administración las de toda la consulta. Las de un profesional dado
 * de baja solo llegan a titular y administración, con una etiqueta neutra.
 */
export default function PortalSignupsPage() {
  const viewer = useViewer();
  const [state, setState] = useState<State>('loading');
  const [items, setItems] = useState<SignupRequest[]>([]);
  const [professionals, setProfessionals] = useState<SchedulingProfessionalContract[]>([]);
  const [filter, setFilter] = useState('');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [linking, setLinking] = useState<SignupRequest | null>(null);
  const [accepted, setAccepted] = useState<Accepted | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const pendingRef = useRef<HTMLHeadingElement>(null);
  // La lista se acorta al aceptar: se lleva a la explicación, que si no queda fuera de la vista en el móvil.
  useEffect(() => { if (pending) pendingRef.current?.focus(); }, [pending]);
  const [confirmBulk, setConfirmBulk] = useState(false);

  const isAdmin = isAdminRole(viewer?.role);
  const showProfessional = viewer?.role !== 'THERAPIST';

  const begin = useLatestRequest();
  // Al terminar una acción se recarga el filtro que se está viendo, no el que había al empezarla.
  const filterRef = useRef(filter);
  filterRef.current = filter;
  const load = useCallback(async (professionalId: string) => {
    const isLatest = begin();
    setState('loading');
    setError('');
    try {
      const rows = await listSignupRequests(professionalId || undefined);
      if (!isLatest()) return;
      setItems(rows);
      setSelectedIds((current) => new Set([...current].filter((id) => rows.some((row) => row.id === id))));
      setState('ready');
    } catch (err) {
      if (!isLatest()) return;
      if (isForbidden(err)) { setState('forbidden'); return; }
      setError(err instanceof Error && err.message ? err.message : 'No se han podido cargar las solicitudes.');
      setState('error');
    }
  }, [begin]);

  useEffect(() => { void load(filter); }, [filter, load]);

  useEffect(() => {
    listProfessionals().then((data) => setProfessionals(data.professionals)).catch(() => setProfessionals([]));
  }, []);

  const nameOf = useMemo(() => {
    const map = new Map(professionals.map((p) => [p.id, p.name]));
    return (id: string) => map.get(id) ?? 'un profesional de la consulta';
  }, [professionals]);

  function toggle(request: SignupRequest, checked: boolean) {
    setSelectedIds((current) => {
      const next = new Set(current);
      if (checked) next.add(request.id); else next.delete(request.id);
      return next;
    });
    setConfirmBulk(false);
  }

  function toggleAll(checked: boolean) {
    setSelectedIds(checked ? new Set(items.map((item) => item.id)) : new Set());
    setConfirmBulk(false);
  }

  /** Con código se enseña; sin él (`activation: null`) se explica quién lo dará. */
  function showResult(result: PortalSignupDecisionContract, who: { first: string; full: string }, context: { email: string; text: string }, done: string) {
    if (result.activation) {
      setAccepted({ code: { patientId: result.patientId, portalAccountId: result.portalAccountId, email: context.email, activation: result.activation }, name: who.first, context: context.text });
      setStatus(`${done} Falta que elija su contraseña con el código.`);
    } else {
      setPending({ patientId: result.patientId, name: who.full });
      setStatus(done);
    }
  }

  async function createPatient(request: SignupRequest) {
    setBusy(true); setError(''); setStatus(''); setPending(null);
    try {
      const result = await acceptCreatingPatient(request.id);
      const full = `${request.firstName} ${request.lastName}`;
      showResult(result, { first: request.firstName, full }, { email: request.email, text: 'Paciente nuevo creado' }, `Solicitud aceptada: ${full} ya tiene ficha.`);
      await load(filterRef.current);
    } catch (err) {
      setError(acceptErrorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function reject(request: SignupRequest) {
    setBusy(true); setError(''); setStatus(''); setPending(null);
    try {
      await rejectSignupRequest(request.id);
      setStatus(`Solicitud de ${request.firstName} ${request.lastName} rechazada.`);
    } catch (err) {
      setError(err instanceof ApiError && err.status === 404 ? 'Esa solicitud ya no existe.' : err instanceof Error && err.message ? err.message : 'No se ha podido rechazar.');
    } finally {
      setBusy(false);
      await load(filterRef.current);
    }
  }

  async function rejectSelected() {
    const ids = [...selectedIds];
    if (!ids.length) return;
    setBusy(true); setError(''); setStatus(''); setPending(null); setConfirmBulk(false);
    try {
      const result = await rejectSignupRequests(ids);
      const done = result.rejected === 1 ? 'Se ha rechazado 1 solicitud.' : `Se han rechazado ${result.rejected} solicitudes.`;
      const missing = result.notFound > 0 ? ` ${result.notFound} ya estaban resueltas o habían caducado.` : '';
      setStatus(done + missing);
      setSelectedIds(new Set());
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : 'No se han podido rechazar las solicitudes.');
    } finally {
      setBusy(false);
      await load(filterRef.current);
    }
  }

  const selectedCount = selectedIds.size;
  const allSelected = items.length > 0 && selectedCount === items.length;

  return (
    <div className="app-layout">
      <Sidebar />
      <main className="dashboard">
        <header className="dashboard-header">
          <div>
            <p className="eyebrow">Portal del paciente</p>
            <h1>Altas del portal</h1>
            <p className="dashboard-subtitle">
              Personas que han escaneado un QR de alta. Comprueba su identidad en persona, vincúlalas a su ficha o crea una nueva. El código para entrar se lo da el profesional que les atiende.
            </p>
          </div>
          {viewer && viewer.role !== 'ASSISTANT' && (
            <div className="dashboard-actions">
              <Link href="/settings/portal-qr" className="agenda-navigation-button"><Icon name="qr" size={18} />{isAdmin ? 'QR de alta' : 'Mi QR de alta'}</Link>
            </div>
          )}
        </header>

        {showProfessional && professionals.length > 1 && (
          <div className="ps-toolbar">
            <label className="ps-filter">
              <span>Profesional</span>
              <select value={filter} onChange={(event) => { setFilter(event.target.value); setSelectedIds(new Set()); }}>
                <option value="">Todos</option>
                {professionals.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </label>
          </div>
        )}

        <p className={status ? 'patient-save-state' : 'bk-live'} role="status" aria-live="polite">{status}</p>
        {pending && (
          <section className="patient-card pa-pending" aria-labelledby="pa-pending-title">
            <h2 id="pa-pending-title" ref={pendingRef} tabIndex={-1}>La cuenta de {pending.name} queda pendiente</h2>
            <p>El código para que elija su contraseña se lo da el profesional que le atiende, desde «Portal del paciente» en su ficha. Hace falta que tenga un proceso activo.</p>
            <div className="pa-actions">
              <Link className="button secondary" href={patientHref(pending.patientId, 'portal')}>Ver su acceso al portal</Link>
              <button type="button" className="bk-link-button" onClick={() => setPending(null)}>Entendido</button>
            </div>
          </section>
        )}
        {error && state !== 'error' && <div className="agenda-error" role="alert">{error}</div>}

        {state === 'loading' && <section className="dashboard-card dashboard-loading" role="status">Cargando solicitudes…</section>}

        {state === 'forbidden' && (
          <section className="dashboard-card">
            <EmptyState icon="lock" title="Sin acceso a esta sección">Las altas del portal las revisa el equipo de la consulta.</EmptyState>
          </section>
        )}

        {state === 'error' && (
          <section className="dashboard-card dashboard-error" role="alert">
            <p>{error}</p>
            <button type="button" className="button secondary" onClick={() => void load(filter)}>Intentar de nuevo</button>
          </section>
        )}

        {state === 'ready' && items.length === 0 && (
          <section className="dashboard-card">
            <EmptyState icon="inbox" title="No hay solicitudes pendientes">
              Cuando alguien escanee un QR de alta y envíe sus datos, aparecerá aquí. Las solicitudes sin respuesta se borran solas a los 14 días.
            </EmptyState>
          </section>
        )}

        {state === 'ready' && items.length > 0 && (
          <>
            <div className="ps-bulkbar" role="group" aria-label="Acciones con varias solicitudes">
              <label className="ps-bulk-all">
                <input type="checkbox" checked={allSelected} disabled={busy} onChange={(event) => toggleAll(event.target.checked)} />
                <span>{selectedCount > 0 ? `${selectedCount} seleccionada${selectedCount === 1 ? '' : 's'}` : `Seleccionar todas (${items.length})`}</span>
              </label>
              {selectedCount > 0 && !confirmBulk && (
                <button type="button" className="button secondary" disabled={busy} onClick={() => setConfirmBulk(true)}>
                  Rechazar {selectedCount === 1 ? 'la seleccionada' : `las ${selectedCount} seleccionadas`}
                </button>
              )}
              {confirmBulk && (
                <div className="bk-inline-confirm ps-bulk-confirm">
                  <span>Se borrarán {selectedCount === 1 ? 'la solicitud' : `${selectedCount} solicitudes`}. No se avisa a nadie.</span>
                  <button type="button" className="button danger" disabled={busy} onClick={() => void rejectSelected()}>Sí, rechazar</button>
                  <button type="button" className="bk-link-button" onClick={() => setConfirmBulk(false)}>Volver</button>
                </div>
              )}
            </div>
            <ul className="bk-req-list">
              {items.map((request) => (
                <SignupRequestCard
                  key={request.id}
                  request={request}
                  professionalName={showProfessional ? nameOf(request.professionalId) : null}
                  selected={selectedIds.has(request.id)}
                  busy={busy}
                  onToggle={toggle}
                  onCreate={(r) => void createPatient(r)}
                  onLink={(r) => { setPending(null); setLinking(r); }}
                  onReject={(r) => void reject(r)}
                />
              ))}
            </ul>
          </>
        )}

        <LinkPatientDialog
          request={linking}
          onClose={() => setLinking(null)}
          onLinked={(result, request, patient) => {
            const full = `${patient.firstName} ${patient.lastName}`;
            showResult(result, { first: patient.firstName, full }, { email: request.email, text: `Vinculada a la ficha de ${full}` }, `Solicitud de ${request.firstName} ${request.lastName} vinculada.`);
            void load(filterRef.current);
          }}
        />
        <ActivationDialog
          code={accepted?.code ?? null}
          personName={accepted?.name}
          context={accepted?.context}
          linkToRecord
          onClose={() => setAccepted(null)}
        />
      </main>
    </div>
  );
}
