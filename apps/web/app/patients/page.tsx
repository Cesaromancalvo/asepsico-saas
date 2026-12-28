'use client';

import {
  FormEvent,
  useEffect,
  useRef,
  useState,
} from 'react';
import Link from 'next/link';
import { api, apiErrorCode } from '@/lib/api';
import Sidebar from '@/components/Sidebar';
import LimitedTextarea from '@/components/LimitedTextarea';
import NewProcessForm from '@/components/NewProcessForm';
import { useOpeningReasonPrompt } from '@/components/OpeningReasonPicker';
import { OpeningCancelled, withOpeningReason } from '@/lib/exceptional-access';
import { DEMO_HINT, useIsDemoEnvironment } from '@/lib/environment';

// Texto revisado por Clio. 409 DEMO_MEMBERS_ACTIVE: fuera del entorno demo, el espacio aún
// tiene cuentas de demostración y la API no deja dar de alta pacientes hasta borrarlas.
const DEMO_MEMBERS_ACTIVE_MESSAGE =
  'Aún no puedes dar de alta pacientes: en esta consulta siguen las cuentas de la demostración. Escríbenos por email para que las borremos y, cuando te lo confirmemos, vuelve a intentarlo.';
import {
  canManageProcess,
  changeProcessStatus as patchProcessStatus,
  fetchConsultationReason,
  isAdminRole,
  isStaffWithProcessAccess,
  processLabel,
  usePatientClinicalAccess,
  useViewer,
} from '@/lib/clinical';
import { patientHref, processHref } from '@/lib/routes';
import { useLatestRequest } from '@/lib/latest-request';
import { NEW_PATIENT_REASON_LIMIT } from '@/lib/text-length';

type PatientStatus =
  | 'ACTIVE'
  | 'PAUSED'
  | 'DISCHARGED'
  | 'ARCHIVED';

type ProcessStatus =
  | 'ACTIVE'
  | 'PAUSED'
  | 'DISCHARGED'
  | 'CLOSED';

type Therapist = {
  id: string;
  firstName: string;
  lastName: string;
  email?: string;
};

// Vista general: sin título del proceso (puede revelar contenido clínico). A recepción
// (ASSISTANT) solo le llega el proceso ACTIVO con id, profesional y hasActiveProcess.
type ClinicalProcess = {
  id: string;
  status?: ProcessStatus;
  hasActiveProcess?: boolean;
  modality?: string;
  frequency?: string;
  startedAt?: string;
  therapist?: Therapist | null;
};

type SessionSummary = {
  id: string;
  startsAt: string;
  endsAt: string;
  status: string;
  type?: string;
};

type PatientSummary = {
  processCount?: number; // recepción no lo recibe
  sessionCount: number;
  activeProcess: ClinicalProcess | null;
  lastSession: SessionSummary | null;
  nextSession: SessionSummary | null;
  therapist: Therapist | null;
};

type Patient = {
  id: string;
  firstName: string;
  lastName: string;
  email?: string;
  phone?: string;
  status: PatientStatus;
  summary: PatientSummary;
};

type PatientsPageResponse = {
  data: Patient[];
  meta: {
    page: number;
    pageSize: number;
    total: number;
    totalPages: number;
  };
};

const TABS: {
  label: string;
  value: PatientStatus;
}[] = [
  {
    label: 'Activos',
    value: 'ACTIVE',
  },
  {
    label: 'Pausados',
    value: 'PAUSED',
  },
  {
    label: 'De alta',
    value: 'DISCHARGED',
  },
  {
    label: 'Archivados',
    value: 'ARCHIVED',
  },
];

const STATUS_LABEL: Record<
  PatientStatus,
  string
> = {
  ACTIVE: 'Activo',
  PAUSED: 'Pausado',
  DISCHARGED: 'De alta',
  ARCHIVED: 'Archivado',
};

function formatDate(
  value?: string | null,
  includeTime = false,
) {
  if (!value) {
    return 'Sin registrar';
  }

  const date = new Date(value);

  if (Number.isNaN(date.getTime())) {
    return 'Fecha no disponible';
  }

  return date.toLocaleDateString('es-ES', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    ...(includeTime
      ? {
          hour: '2-digit',
          minute: '2-digit',
        }
      : {}),
  });
}

function therapistName(
  therapist?: Therapist | null,
) {
  if (!therapist) {
    return 'Sin terapeuta asignado';
  }

  return `${therapist.firstName} ${therapist.lastName}`;
}

export default function PatientsPage() {
  const [page, setPage] =
    useState<PatientsPageResponse>({
      data: [],
      meta: {
        page: 1,
        pageSize: 20,
        total: 0,
        totalPages: 1,
      },
    });

  const [status, setStatus] =
    useState<PatientStatus>('ACTIVE');

  const [selectedPatientId, setSelectedPatientId] =
    useState<string | null>(null);

  const [loading, setLoading] =
    useState(true);

  const [error, setError] = useState('');
  const { ask: askOpeningReason, dialog: openingReasonDialog } = useOpeningReasonPrompt('Reactivar proceso');
  const [createError, setCreateError] = useState('');

  // El rol solo decide acciones de gestión. El contenido clínico (motivo de consulta) solo se
  // pide si la API indica que el usuario puede leer algo clínico de este paciente.
  const viewer = useViewer();
  const demo = useIsDemoEnvironment();

  const [selectedReason, setSelectedReason] =
    useState<{
      patientId: string;
      reason: string | null;
    } | null>(null);

  const selectedPatient =
    page.data.find(
      (patient) =>
        patient.id === selectedPatientId,
    ) ?? null;

  const { access: selectedAccess } =
    usePatientClinicalAccess(
      selectedPatientId,
      viewer !== null &&
        isStaffWithProcessAccess(viewer.role),
    );

  const begin = useLatestRequest();
  // Al terminar una acción se recarga la pestaña que se está viendo, no la que había al empezarla.
  const statusRef = useRef(status);
  statusRef.current = status;

  async function load(
    targetStatus = statusRef.current,
  ) {
    const isLatest = begin();
    try {
      setLoading(true);
      setError('');

      const response =
        await api<PatientsPageResponse>(
          `/patients?status=${targetStatus}&pageSize=50`,
        );

      if (!isLatest()) return;
      setPage(response);

      setSelectedPatientId(
        (currentId) => {
          const stillExists =
            response.data.some(
              (patient) =>
                patient.id === currentId,
            );

          if (stillExists) {
            return currentId;
          }

          return response.data[0]?.id ?? null;
        },
      );
    } catch (err) {
      if (!isLatest()) return;
      setError(
        err instanceof Error
          ? err.message
          : 'No se pudieron cargar los pacientes',
      );
    } finally {
      if (isLatest()) setLoading(false);
    }
  }

  useEffect(() => {
    load(status);
  }, [status]);

  useEffect(() => {
    if (!selectedAccess.treating || !selectedPatientId) {
      setSelectedReason(null);
      return;
    }

    let cancelled = false;

    // Un 403 se tolera igualmente: fetchConsultationReason devuelve null.
    fetchConsultationReason(
      selectedPatientId,
    ).then((reason) => {
      if (!cancelled) {
        setSelectedReason({
          patientId: selectedPatientId,
          reason,
        });
      }
    });

    return () => {
      cancelled = true;
    };
  }, [selectedAccess.treating, selectedPatientId]);

  const selectedPatientReason =
    selectedReason &&
    selectedReason.patientId ===
      selectedPatientId
      ? selectedReason.reason
      : null;

  async function createPatient(
    event: FormEvent<HTMLFormElement>,
  ) {
    event.preventDefault();

    const form = event.currentTarget;
    const formData = new FormData(form);

    // El motivo de consulta solo lo envía un rol clínico y solo si tiene contenido:
    // nunca "" ni null (la API responde 403 a un ASSISTANT aunque el valor esté vacío).
    const consultationReason =
      viewer?.isClinician
        ? String(
            formData.get(
              'consultationReason',
            ) ?? '',
          ).trim()
        : '';

    try {
      setError('');
      setCreateError('');

      await api('/patients', {
        method: 'POST',
        body: JSON.stringify({
          firstName:
            formData.get('firstName'),
          lastName:
            formData.get('lastName'),
          email:
            formData.get('email') ||
            undefined,
          phone:
            formData.get('phone') ||
            undefined,
          ...(consultationReason
            ? { consultationReason }
            : {}),
        }),
      });

      form.reset();

      if (statusRef.current !== 'ACTIVE') {
        setStatus('ACTIVE');
      } else {
        await load('ACTIVE');
      }
    } catch (err) {
      // El error del alta se enseña junto al formulario, no arriba de la página.
      setCreateError(
        apiErrorCode(err) === 'DEMO_MEMBERS_ACTIVE'
          ? DEMO_MEMBERS_ACTIVE_MESSAGE
          : err instanceof Error
            ? err.message
            : 'No se pudo crear el paciente',
      );
    }
  }

  async function changeStatus(
    id: string,
    next:
      | 'ACTIVE'
      | 'PAUSED'
      | 'DISCHARGED',
  ) {
    try {
      setError('');

      await api(
        `/patients/${id}/status`,
        {
          method: 'PATCH',
          body: JSON.stringify({
            status: next,
          }),
        },
      );

      await load();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'No se pudo cambiar el estado',
      );
    }
  }

  // Transiciones válidas, en espejo de ALLOWED_TRANSITIONS en clinical-processes.service.ts.
  // CLOSED es terminal: no se ofrece ningún botón para salir de ahí.
  const PROCESS_TRANSITIONS: Record<ProcessStatus, { label: string; to: ProcessStatus }[]> = {
    ACTIVE: [
      { label: 'Pausar', to: 'PAUSED' },
      { label: 'Dar de alta', to: 'DISCHARGED' },
      { label: 'Cerrar proceso', to: 'CLOSED' },
    ],
    PAUSED: [
      { label: 'Reactivar', to: 'ACTIVE' },
      { label: 'Dar de alta', to: 'DISCHARGED' },
      { label: 'Cerrar proceso', to: 'CLOSED' },
    ],
    DISCHARGED: [{ label: 'Reabrir proceso', to: 'ACTIVE' }],
    CLOSED: [],
  };

  async function changeProcessStatus(processId: string, next: ProcessStatus) {
    try {
      setError('');
      // H6: reactivar sobre historia ajena pide motivo (OWNER/ADMIN) o lo hace la dirección (THERAPIST).
      if (next === 'ACTIVE') await withOpeningReason((code) => patchProcessStatus(processId, next, code), askOpeningReason);
      else await patchProcessStatus(processId, next);
      await load();
    } catch (err) {
      if (err instanceof OpeningCancelled) return;
      setError(err instanceof Error ? err.message : 'No se pudo cambiar el estado del proceso');
    }
  }

  async function archive(id: string) {
    try {
      setError('');

      await api(`/patients/${id}`, {
        method: 'DELETE',
      });

      await load();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'No se pudo archivar',
      );
    }
  }

  async function restore(id: string) {
    try {
      setError('');

      await api(
        `/patients/${id}/restore`,
        {
          method: 'POST',
        },
      );

      await load();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'No se pudo restaurar',
      );
    }
  }

  return (
    <div className="app-layout">
      <Sidebar />
      <main className="patient-record-page">
        <header className="patient-record-header">
          <div><span className="eyebrow">Pacientes</span><h1>Pacientes y procesos</h1><p>Selecciona un paciente, abre su ficha o gestiona su proceso terapéutico sin salir de la navegación principal.</p></div>
          <Link href="/follow-up" className="button">Ir a seguimiento</Link>
        </header>

      {error && (
        <p className="error">{error}</p>
      )}

      <div className="patients-layout">
        <section className="card">
          <div
            style={{
              display: 'flex',
              gap: 8,
              marginBottom: 18,
              flexWrap: 'wrap',
            }}
          >
            {TABS.map((tab) => (
              <button
                key={tab.value}
                className={
                  status === tab.value
                    ? 'button'
                    : 'button secondary'
                }
                onClick={() =>
                  setStatus(tab.value)
                }
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div
            style={{
              display: 'flex',
              justifyContent:
                'space-between',
              alignItems: 'center',
              marginBottom: 16,
              gap: 12,
            }}
          >
            <div>
              <h2
                style={{
                  marginBottom: 4,
                }}
              >
                Pacientes
              </h2>

              <div className="muted">
                {page.meta.total}{' '}
                {page.meta.total === 1
                  ? 'persona'
                  : 'personas'}
              </div>
            </div>
          </div>

          {loading ? (
            <p className="muted">
              Cargando pacientes…
            </p>
          ) : (
            <div className="stack">
              {page.data.map((patient) => {
                const isSelected =
                  patient.id ===
                  selectedPatientId;

                return (
                  <article
                    className="patient"
                    key={patient.id}
                    onClick={() =>
                      setSelectedPatientId(
                        patient.id,
                      )
                    }
                    style={{
                      cursor: 'pointer',
                      border: isSelected
                        ? '2px solid currentColor'
                        : undefined,
                      display: 'block',
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        justifyContent:
                          'space-between',
                        gap: 16,
                        alignItems:
                          'flex-start',
                      }}
                    >
                      <div>
                        <strong>
                          {patient.firstName}{' '}
                          {patient.lastName}
                        </strong>

                        <div
                          className="muted"
                          style={{
                            marginTop: 4,
                          }}
                        >
                          {patient.email ||
                            patient.phone ||
                            'Sin datos de contacto'}
                        </div>
                      </div>

                      <span
                        style={{
                          fontSize: 13,
                          fontWeight: 600,
                        }}
                      >
                        {
                          STATUS_LABEL[
                            patient.status
                          ]
                        }
                      </span>
                    </div>

                    <div className="patients-row-stats">
                      {patient.summary.processCount !== undefined && (
                      <div>
                        <div className="muted">
                          Procesos
                        </div>
                        <strong>
                          {
                            patient.summary
                              .processCount
                          }
                        </strong>
                      </div>
                      )}

                      <div>
                        <div className="muted">
                          Sesiones
                        </div>
                        <strong>
                          {
                            patient.summary
                              .sessionCount
                          }
                        </strong>
                      </div>

                      <div>
                        <div className="muted">
                          Última sesión
                        </div>
                        <strong
                          style={{
                            fontSize: 13,
                          }}
                        >
                          {formatDate(
                            patient.summary
                              .lastSession
                              ?.startsAt,
                          )}
                        </strong>
                      </div>

                      <div>
                        <div className="muted">
                          Próxima sesión
                        </div>
                        <strong
                          style={{
                            fontSize: 13,
                          }}
                        >
                          {formatDate(
                            patient.summary
                              .nextSession
                              ?.startsAt,
                            true,
                          )}
                        </strong>
                      </div>
                    </div>

                    <div
                      style={{
                        display: 'flex',
                        justifyContent:
                          'space-between',
                        alignItems: 'center',
                        gap: 12,
                        marginTop: 16,
                        flexWrap: 'wrap',
                      }}
                    >
                      <div className="muted">
                        {processLabel(
                          patient.summary
                            .activeProcess,
                        )}
                        {' · '}
                        {therapistName(
                          patient.summary
                            .therapist,
                        )}
                      </div>

                      <div
                        style={{
                          display: 'flex',
                          gap: 6,
                          flexWrap: 'wrap',
                        }}
                        onClick={(event) =>
                          event.stopPropagation()
                        }
                      >
                        <Link href={patientHref(patient.id)} className="button">Abrir ficha</Link>

                        {patient.status ===
                          'ACTIVE' && (
                          <>
                            <button
                              className="button secondary"
                              onClick={() =>
                                changeStatus(
                                  patient.id,
                                  'PAUSED',
                                )
                              }
                            >
                              Pausar
                            </button>

                            <button
                              className="button secondary"
                              onClick={() =>
                                changeStatus(
                                  patient.id,
                                  'DISCHARGED',
                                )
                              }
                            >
                              Dar de alta
                            </button>
                          </>
                        )}

                        {patient.status ===
                          'PAUSED' && (
                          <>
                            <button
                              className="button secondary"
                              onClick={() =>
                                changeStatus(
                                  patient.id,
                                  'ACTIVE',
                                )
                              }
                            >
                              Reactivar
                            </button>

                            <button
                              className="button secondary"
                              onClick={() =>
                                changeStatus(
                                  patient.id,
                                  'DISCHARGED',
                                )
                              }
                            >
                              Dar de alta
                            </button>
                          </>
                        )}

                        {patient.status ===
                          'DISCHARGED' && (
                          <button
                            className="button secondary"
                            onClick={() =>
                              changeStatus(
                                patient.id,
                                'ACTIVE',
                              )
                            }
                          >
                            Reabrir
                          </button>
                        )}

                        {patient.status !==
                          'ARCHIVED' && (
                          <button
                            className="button secondary"
                            onClick={() =>
                              archive(
                                patient.id,
                              )
                            }
                          >
                            Archivar
                          </button>
                        )}

                        {patient.status ===
                          'ARCHIVED' && (
                          <button
                            className="button secondary"
                            onClick={() =>
                              restore(
                                patient.id,
                              )
                            }
                          >
                            Restaurar
                          </button>
                        )}
                      </div>
                    </div>
                  </article>
                );
              })}

              {page.data.length === 0 && (
                <p className="muted">
                  No hay pacientes en esta
                  vista.
                </p>
              )}
            </div>
          )}
        </section>

        <aside
          style={{
            display: 'grid',
            gap: 20,
          }}
        >
          {selectedPatient ? (
            <section className="card">
              <div className="muted">
                Expediente seleccionado
              </div>

              <h2
                style={{
                  marginTop: 6,
                  marginBottom: 4,
                }}
              >
                {selectedPatient.firstName}{' '}
                {selectedPatient.lastName}
              </h2>

              <p className="muted">
                {STATUS_LABEL[
                  selectedPatient.status
                ]}
                {' · '}
                {selectedPatient.email ||
                  selectedPatient.phone ||
                  'Sin datos de contacto'}
              </p>

              <div
                style={{
                  display: 'grid',
                  gap: 12,
                  marginTop: 20,
                }}
              >
                <div>
                  <div className="muted">
                    Proceso actual
                  </div>

                  <strong>
                    {processLabel(
                      selectedPatient.summary
                        .activeProcess,
                    )}
                  </strong>

                  {selectedPatient.summary.activeProcess && viewer && isStaffWithProcessAccess(viewer.role) && (
                    <Link
                      href={processHref(selectedPatient.id, selectedPatient.summary.activeProcess.id)}
                      className="button secondary"
                      style={{ marginTop: 8 }}
                    >
                      Abrir proceso
                    </Link>
                  )}
                  {selectedPatient.summary.activeProcess?.status && canManageProcess(viewer, selectedPatient.summary.activeProcess) && (
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 8 }}>
                      {PROCESS_TRANSITIONS[selectedPatient.summary.activeProcess.status].map((t) => (
                        <button
                          key={t.to}
                          type="button"
                          className="button secondary"
                          onClick={() => changeProcessStatus(selectedPatient.summary.activeProcess!.id, t.to)}
                        >
                          {t.label}
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                <div>
                  <div className="muted">
                    Terapeuta responsable
                  </div>

                  <strong>
                    {therapistName(
                      selectedPatient.summary
                        .therapist,
                    )}
                  </strong>
                </div>

                {viewer && isStaffWithProcessAccess(viewer.role) && (
                <div>
                  <div className="muted">
                    Frecuencia
                  </div>

                  <strong>
                    {selectedPatient.summary
                      .activeProcess
                      ?.frequency ||
                      'No indicada'}
                  </strong>
                </div>
                )}

                <div>
                  <div className="muted">
                    Próxima sesión
                  </div>

                  <strong>
                    {formatDate(
                      selectedPatient.summary
                        .nextSession
                        ?.startsAt,
                      true,
                    )}
                  </strong>
                </div>
              </div>

              {(!selectedPatient.summary
                .activeProcess ||
                selectedPatient.summary
                  .activeProcess.status ===
                  'CLOSED') &&
                selectedPatient.status !==
                  'ARCHIVED' &&
                viewer &&
                (isAdminRole(viewer.role) ||
                  viewer.isClinician) && (
                  <div style={{ marginTop: 24 }}>
                    <NewProcessForm
                      key={selectedPatient.id}
                      patientId={selectedPatient.id}
                      viewer={viewer}
                      initialReason={selectedPatientReason}
                      onCreated={() => load()}
                    />
                  </div>
                )}
            </section>
          ) : (
            <section className="card">
              <h2>
                Expediente clínico
              </h2>

              <p className="muted">
                Selecciona un paciente para
                consultar su proceso.
              </p>
            </section>
          )}

          <section className="card">
            <h2>Nueva persona</h2>

            {demo && (
              <p className="e1-notice" role="note">{DEMO_HINT.newPatient}</p>
            )}

            <form
              onSubmit={createPatient}
            >
              <label className="field">
                Nombre
                <input
                  name="firstName"
                  required
                  minLength={2}
                />
              </label>

              <label className="field">
                Apellidos
                <input
                  name="lastName"
                  required
                  minLength={2}
                />
              </label>

              <label className="field">
                Correo
                <input
                  name="email"
                  type="email"
                />
              </label>

              <label className="field">
                Teléfono
                <input name="phone" />
              </label>

              {viewer?.isClinician && (
                <label className="field">
                  Motivo de consulta
                  <LimitedTextarea
                    name="consultationReason"
                    rows={2}
                    limit={NEW_PATIENT_REASON_LIMIT}
                    aria-describedby={demo ? 'new-patient-reason-hint' : undefined}
                  />
                  {demo && <small id="new-patient-reason-hint" className="demo-hint">{DEMO_HINT.clinicalFreeText}</small>}
                </label>
              )}

              {createError && (
                <p className="error" role="alert">{createError}</p>
              )}

              <button className="button">
                Crear paciente
              </button>
            </form>
          </section>
        </aside>
      </div>
      {openingReasonDialog}
      </main>
    </div>
  );
}