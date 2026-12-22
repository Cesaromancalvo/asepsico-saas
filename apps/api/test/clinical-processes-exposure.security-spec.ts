import { ForbiddenException } from '@nestjs/common';
import { ClinicalProcessesService } from '../src/clinical-processes/clinical-processes.service';
import { SessionsService } from '../src/sessions/sessions.service';
import { PatientCareService } from '../src/patients/patient-care.service';
import { PatientTasksService } from '../src/patients/patient-tasks.service';
import { encryptField } from '../src/common/crypto/field-encryption';
import { treating, treatingAccessStub, withClinicalAccess } from './support/clinical-access-fixture';

/**
 * Regresión de los hallazgos de Argos que quedaron fuera de la PR #13:
 *  1. GET /clinical-processes (listado) devolvía las sesiones completas con notes/internalSummary
 *     (y la narrativa del propio proceso). Los listados nunca devuelven narrativa clínica.
 *  2. GET /clinical-processes/:id devolvía el paciente completo (patient: true), con
 *     Patient.consultationReason, que solo se sirve desde /patients/:id/consultation-reason.
 *  3. Historia clínica, objetivos y tareas se leían filtrando solo por patientId; ahora también
 *     por el workspace del paciente (patientChildScope), como defensa en profundidad.
 *  + GET /sessions (agenda, visible para ASSISTANT) devolvía notes, internalSummary y el título
 *     del proceso clínico.
 *
 * Los dobles de Prisma devuelven SIEMPRE la fila completa (ignoran `select`): peor caso, así se
 * comprueba la proyección de la respuesta; aparte se comprueba el `select` enviado a Prisma.
 * Datos 100 % ficticios.
 */

const owner = { sub: 'owner-1', workspaceId: 'ws-1', role: 'OWNER', email: 'o@example.com' } as any;
const admin = { sub: 'admin-1', workspaceId: 'ws-1', role: 'ADMIN', email: 'ad@example.com' } as any;
const therapist = { sub: 'therapist-1', workspaceId: 'ws-1', role: 'THERAPIST', email: 't@example.com' } as any;
const assistant = { sub: 'assistant-1', workspaceId: 'ws-1', role: 'ASSISTANT', email: 'a@example.com' } as any;
const CLINICAL: [string, any][] = [['OWNER', owner], ['ADMIN', admin], ['THERAPIST', therapist]];
const STAFF: [string, any][] = [...CLINICAL, ['ASSISTANT', assistant]];

const PATIENT_REASON = 'Motivo ficticio del paciente';
const PROCESS_TITLE = 'Titulo ficticio del proceso';
const PROCESS_REASON = 'Motivo ficticio del proceso';
const PROCESS_GOALS = 'Objetivos ficticios del proceso';
const PROCESS_NOTES = 'Notas internas ficticias del proceso';
const SESSION_NOTES = 'Nota ficticia de la sesion';
const SESSION_SUMMARY = 'Resumen interno ficticio de la sesion';

function sessionRow(id = 'sess-1') {
  return {
    id, workspaceId: 'ws-1', patientId: 'patient-1', therapistId: 'therapist-1', clinicalProcessId: 'proc-1',
    startsAt: new Date('2026-01-01T10:00:00Z'), endsAt: new Date('2026-01-01T11:00:00Z'),
    status: 'COMPLETED', type: 'INDIVIDUAL', location: null, videoCallUrl: null,
    notes: encryptField(SESSION_NOTES), internalSummary: encryptField(SESSION_SUMMARY),
    createdAt: new Date('2026-01-01'), updatedAt: new Date('2026-01-01'),
  };
}

function patientRow() {
  return {
    id: 'patient-1', workspaceId: 'ws-1', firstName: 'Paciente', lastName: 'Ficticio',
    email: 'paciente@example.com', phone: null, birthDate: null,
    consultationReason: encryptField(PATIENT_REASON),
    status: 'ACTIVE', portalAccessMode: 'PATIENT_ONLY',
    createdAt: new Date('2026-01-01'), updatedAt: new Date('2026-01-02'),
    deletedAt: null, blockedAt: null, retentionUntil: null,
  };
}

function processRow() {
  return {
    id: 'proc-1', workspaceId: 'ws-1', patientId: 'patient-1', therapistId: 'therapist-1',
    title: PROCESS_TITLE, consultationReason: encryptField(PROCESS_REASON), goals: encryptField(PROCESS_GOALS),
    internalNotes: encryptField(PROCESS_NOTES), modality: 'IN_PERSON', frequency: 'WEEKLY', status: 'ACTIVE',
    startedAt: new Date('2026-01-01'), endedAt: null, createdAt: new Date('2026-01-01'), updatedAt: new Date('2026-01-02'),
    patient: patientRow(),
    therapist: { id: 'therapist-1', firstName: 'T', lastName: 'F', email: 't@example.com' },
    sessions: [sessionRow('sess-1'), sessionRow('sess-2')],
    _count: { sessions: 2 },
  };
}

function expectNoNarrative(value: unknown, forbidden: string[]) {
  const json = JSON.stringify(value);
  expect(json).not.toMatch(/enc:v[12]:/);
  for (const text of forbidden) expect(json).not.toContain(text);
}

describe('GET /clinical-processes (listado) sin notas de sesión ni narrativa clínica', () => {
  it.each(CLINICAL)('%s: las sesiones del listado son solo metadatos', async (_role, actor) => {
    const prisma: any = treating({
      clinicalProcess: { findMany: jest.fn(async () => [processRow()]), count: jest.fn(async () => 1) },
    }, actor);
    const result = await new ClinicalProcessesService(prisma).list('ws-1', actor, {} as any);

    expect(result.data).toHaveLength(1);
    const [row] = result.data as any[];
    expect(row.id).toBe('proc-1');
    expect(row.sessions).toHaveLength(2);
    expect(row.sessions[0]).toMatchObject({ id: 'sess-1', status: 'COMPLETED' });
    for (const session of row.sessions) {
      expect(session).not.toHaveProperty('notes');
      expect(session).not.toHaveProperty('internalSummary');
    }
    for (const field of ['consultationReason', 'goals', 'internalNotes']) expect(row).not.toHaveProperty(field);
    expect(row.patient).not.toHaveProperty('consultationReason');
    expectNoNarrative(result, [SESSION_NOTES, SESSION_SUMMARY, PROCESS_REASON, PROCESS_GOALS, PROCESS_NOTES, PATIENT_REASON]);

    const args = prisma.clinicalProcess.findMany.mock.calls.map((call: any[]) => call[0]).find((a: any) => a.select?.sessions);
    expect(args.include).toBeUndefined();
    expect(args.select.sessions.select).toBeDefined();
    expect(args.select.sessions.select).not.toHaveProperty('notes');
    expect(args.select.sessions.select).not.toHaveProperty('internalSummary');
    for (const field of ['consultationReason', 'goals', 'internalNotes']) expect(args.select).not.toHaveProperty(field);
  });
});

describe('GET /clinical-processes/:id no devuelve el motivo de consulta del paciente', () => {
  it.each(CLINICAL)('%s: paciente proyectado con la vista general', async (_role, actor) => {
    const prisma: any = treating({ clinicalProcess: { findFirst: jest.fn(async () => processRow()) }, clinicalProcessPrivateNote: { count: jest.fn(async () => 0) }, auditLog: { create: jest.fn(async () => ({})) } }, actor);
    const result: any = await new ClinicalProcessesService(prisma).get('ws-1', actor, 'proc-1');

    expect(result.patient).toMatchObject({ id: 'patient-1', firstName: 'Paciente' });
    expect(result.patient).not.toHaveProperty('consultationReason');
    expect(JSON.stringify(result.patient)).not.toMatch(/enc:v[12]:/);
    expect(JSON.stringify(result)).not.toContain(PATIENT_REASON);
    // El detalle del proceso sí conserva su propio contenido clínico (descifrado).
    expect(result.consultationReason).toBe(PROCESS_REASON);

    const args = prisma.clinicalProcess.findFirst.mock.calls[0][0];
    expect(args.where).toMatchObject({ id: 'proc-1', workspaceId: 'ws-1' });
    expect(args.include.patient).not.toBe(true);
    expect(args.include.patient.select).not.toHaveProperty('consultationReason');
  });
});

const args0 = (prisma: any) => prisma.session.findMany.mock.calls[0][0];

describe('GET /sessions (agenda) sin notas ni título del proceso', () => {
  it.each(STAFF)('%s: solo metadatos de la sesión', async (_role, actor) => {
    const full = { ...sessionRow(), patient: patientRow(), therapist: { id: 'therapist-1', firstName: 'T', lastName: 'F' }, clinicalProcess: processRow() };
    const prisma: any = { session: { findMany: jest.fn(async () => [full]), count: jest.fn(async () => 1) } };
    const result: any = await new SessionsService(prisma).list('ws-1', actor, {} as any);

    const [row] = result.data;
    if (actor.role === 'ASSISTANT') {
      // Recepción: nada del proceso clínico (regla dura 2), ni su id: solo hasClinicalProcess.
      expect(row).toMatchObject({ id: 'sess-1', status: 'COMPLETED', hasClinicalProcess: true });
      expect(row).not.toHaveProperty('clinicalProcess');
      expect(row).not.toHaveProperty('clinicalProcessId');
      expect(JSON.stringify(result)).not.toContain('proc-1');
      expect(args0(prisma).select).not.toHaveProperty('clinicalProcess');
    } else {
      expect(row).toMatchObject({ id: 'sess-1', status: 'COMPLETED', clinicalProcess: { id: 'proc-1', modality: 'IN_PERSON', status: 'ACTIVE' } });
      expect(row.clinicalProcess).not.toHaveProperty('title');
    }
    expect(row).not.toHaveProperty('notes');
    expect(row).not.toHaveProperty('internalSummary');
    expect(row.patient).not.toHaveProperty('consultationReason');
    expectNoNarrative(result, [SESSION_NOTES, SESSION_SUMMARY, PROCESS_TITLE, PROCESS_REASON, PATIENT_REASON]);

    const args = prisma.session.findMany.mock.calls[0][0];
    expect(args.include).toBeUndefined();
    expect(args.select).not.toHaveProperty('notes');
    expect(args.select).not.toHaveProperty('internalSummary');
    expect(args.select.clinicalProcess?.select ?? {}).not.toHaveProperty('title');
  });
});

/**
 * Doble de Prisma que SÍ aplica el filtro de workspace a través de la relación `patient`: el
 * paciente pertenece a ws-2, pero el control de acceso (stub) deja pasar la petición de ws-1
 * (simula un fallo o carrera en esa comprobación). Solo una lectura acotada con
 * patientChildScope deja de devolver las filas del otro workspace.
 */
function crossTenantPrisma() {
  const patients = [{ id: 'patient-1', workspaceId: 'ws-2' }];
  const matches = (row: any, where: any = {}) => Object.entries(where).every(([key, filter]: [string, any]) => {
    if (key === 'patient') {
      const p = patients.find((x) => x.id === row.patientId);
      return Boolean(p) && Object.entries(filter).every(([k, v]) => (p as any)[k] === v);
    }
    return row[key] === filter;
  });
  const store = {
    clinicalHistory: [{ id: 'h-1', patientId: 'patient-1', reasonForConsultation: encryptField(PATIENT_REASON) }],
    therapyGoal: [{ id: 'g-1', patientId: 'patient-1', title: encryptField(PROCESS_GOALS), description: null }],
    therapeuticTask: [{ id: 't-1', patientId: 'patient-1', title: encryptField(PROCESS_NOTES), instructions: null }],
  } as Record<string, any[]>;
  const model = (name: string) => ({
    findUnique: jest.fn(async ({ where }: any) => store[name].find((r) => matches(r, where)) ?? null),
    findFirst: jest.fn(async ({ where }: any) => store[name].find((r) => matches(r, where)) ?? null),
    findMany: jest.fn(async ({ where }: any) => store[name].filter((r) => matches(r, where))),
  });
  return { clinicalHistory: model('clinicalHistory'), therapyGoal: model('therapyGoal'), therapeuticTask: model('therapeuticTask') } as any;
}
const permissiveAccess: any = treatingAccessStub({ id: 'patient-1', workspaceId: 'ws-1', status: 'ACTIVE' });

describe('Lecturas hijas del paciente acotadas también por workspace (patientChildScope)', () => {
  it('GET /patients/:id/history no devuelve la historia de un paciente de otro workspace', async () => {
    const prisma = crossTenantPrisma();
    const result: any = await new PatientCareService(prisma, permissiveAccess).getClinicalHistory('ws-1', owner, 'patient-1');
    expect(result.id).toBeUndefined();
    expect(result.reasonForConsultation).toBeNull();
    expect(JSON.stringify(result)).not.toContain(PATIENT_REASON);
  });

  it('GET /patients/:id/goals no devuelve objetivos de un paciente de otro workspace', async () => {
    const prisma = crossTenantPrisma();
    const result = await new PatientCareService(prisma, permissiveAccess).getTherapyGoals('ws-1', owner, 'patient-1');
    expect(result).toEqual([]);
    expect(prisma.therapyGoal.findMany.mock.calls[0][0].where).toMatchObject({ patientId: 'patient-1', patient: { workspaceId: 'ws-1' } });
  });

  it('GET /patients/:id/tasks no devuelve tareas de un paciente de otro workspace', async () => {
    const prisma = crossTenantPrisma();
    const result = await new PatientTasksService(prisma, permissiveAccess).getTherapeuticTasks('ws-1', owner, 'patient-1');
    expect(result).toEqual([]);
    expect(prisma.therapeuticTask.findMany.mock.calls[0][0].where).toMatchObject({ patientId: 'patient-1', patient: { workspaceId: 'ws-1' } });
  });
});

/**
 * Condiciones de Argos sobre Sessions: el detalle y las escrituras de notas son contenido
 * clínico. ASSISTANT solo ve metadatos y no puede escribir notes ni internalSummary.
 */
function sessionsPrisma() {
  const full = {
    ...sessionRow(), status: 'SCHEDULED',
    patient: patientRow(), therapist: { id: 'therapist-1', firstName: 'T', lastName: 'F' }, clinicalProcess: processRow(),
  };
  const prisma: any = {
    session: {
      findFirst: jest.fn(async () => full),
      findMany: jest.fn(async () => []),
      create: jest.fn(async () => full),
      update: jest.fn(async () => full),
      updateMany: jest.fn(async () => ({ count: 1 })),
    },
    patient: { findFirst: jest.fn(async () => patientRow()) },
    clinicalProcess: { findFirst: jest.fn(async () => processRow()), findMany: jest.fn(async () => [processRow()]) },
    workspaceMember: { findFirst: jest.fn(async () => ({ role: 'THERAPIST' })), findMany: jest.fn(async () => [{ userId: 'therapist-1' }]) },
    auditLog: { create: jest.fn(async () => ({})) },
    // Aviso en la app al profesional cuando otra persona cancela su cita.
    notification: { createMany: jest.fn(async () => ({ count: 1 })), create: jest.fn(async () => ({})) },
    // Cancelar toma el lock de la agenda y cierra las solicitudes del portal de esa cita.
    appointmentRequest: { findMany: jest.fn(async () => []) },
    workspace: { findFirst: jest.fn(async () => ({ timeZone: 'Europe/Madrid' })) },
    $executeRaw: jest.fn(async () => 1),
  };
  prisma.$transaction = jest.fn(async (cb: any) => cb(prisma));
  return prisma;
}

function expectNoWrites(prisma: any) {
  expect(prisma.$transaction).not.toHaveBeenCalled();
  expect(prisma.session.create).not.toHaveBeenCalled();
  expect(prisma.session.update).not.toHaveBeenCalled();
  expect(prisma.session.updateMany).not.toHaveBeenCalled();
  expect(prisma.auditLog.create).not.toHaveBeenCalled();
}

describe('GET /sessions/:id y escrituras de notas por rol', () => {
  it('ASSISTANT en GET /sessions/:id: sin notes, internalSummary ni nada del proceso clínico', async () => {
    const prisma = sessionsPrisma();
    const result: any = await new SessionsService(prisma).get('ws-1', assistant, 'sess-1');
    expect(result).toMatchObject({ id: 'sess-1', therapistId: 'therapist-1', hasClinicalProcess: true });
    expect(result).not.toHaveProperty('clinicalProcessId');
    expect(JSON.stringify(result)).not.toContain('proc-1');
    expect(result).not.toHaveProperty('notes');
    expect(result).not.toHaveProperty('internalSummary');
    expect(result).not.toHaveProperty('clinicalProcess');
    expect(prisma.session.findFirst.mock.calls[0][0].select).not.toHaveProperty('clinicalProcess');
    expectNoNarrative(result, [SESSION_NOTES, SESSION_SUMMARY, PROCESS_TITLE, PROCESS_REASON, PATIENT_REASON]);
    const args = prisma.session.findFirst.mock.calls[0][0];
    expect(args.where).toMatchObject({ id: 'sess-1', workspaceId: 'ws-1' });
    expect(args.include).toBeUndefined();
    expect(args.select).not.toHaveProperty('notes');
    expect(args.select).not.toHaveProperty('internalSummary');
    expect(args.select.clinicalProcess?.select ?? {}).not.toHaveProperty('title');
  });

  it('OWNER que trata al paciente en GET /sessions/:id ve las notas, pero no el resumen interno ajeno', async () => {
    const prisma = treating(sessionsPrisma(), owner);
    const result: any = await new SessionsService(prisma).get('ws-1', owner, 'sess-1');
    expect(result.notes).toBe(SESSION_NOTES);
    expect(result).not.toHaveProperty('internalSummary');
  });

  it('OWNER que NO trata al paciente en GET /sessions/:id: vista administrativa, sin notas', async () => {
    const prisma = withClinicalAccess(sessionsPrisma(), { members: [{ userId: 'owner-1', role: 'OWNER', isClinician: true }] });
    const result: any = await new SessionsService(prisma).get('ws-1', owner, 'sess-1');
    expect(result).not.toHaveProperty('notes');
    expect(result).not.toHaveProperty('internalSummary');
    expect(result.clinicalProcess).not.toHaveProperty('title');
    expectNoNarrative(result, [SESSION_NOTES, SESSION_SUMMARY, PROCESS_TITLE, PROCESS_REASON, PATIENT_REASON]);
  });

  it('THERAPIST ajeno en GET /sessions/:id → 403', async () => {
    const prisma = withClinicalAccess(sessionsPrisma(), { members: [{ userId: 'therapist-2', role: 'THERAPIST', isClinician: true }] });
    const other = { ...therapist, sub: 'therapist-2' };
    await expect(new SessionsService(prisma).get('ws-1', other, 'sess-1')).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('ASSISTANT en PATCH /sessions/:id/notes → 403 sin escribir', async () => {
    const prisma = sessionsPrisma();
    await expect(new SessionsService(prisma).updateNotes('ws-1', assistant, 'sess-1', { notes: 'x', internalSummary: 'y' } as any))
      .rejects.toBeInstanceOf(ForbiddenException);
    expectNoWrites(prisma);
  });

  it('ASSISTANT en POST /sessions con notes → 403 sin escribir', async () => {
    const prisma = sessionsPrisma();
    const dto = { patientId: 'patient-1', startsAt: '2026-02-01T10:00:00Z', endsAt: '2026-02-01T11:00:00Z', notes: 'x' } as any;
    await expect(new SessionsService(prisma).create('ws-1', assistant, dto)).rejects.toBeInstanceOf(ForbiddenException);
    expectNoWrites(prisma);
  });

  it.each([['con texto', 'x'], ['vacías', ''], ['null', null]])('ASSISTANT en PATCH /sessions/:id con notes %s → 403 sin escribir', async (_label, notes) => {
    const prisma = sessionsPrisma();
    await expect(new SessionsService(prisma).reschedule('ws-1', assistant, 'sess-1', { startsAt: '2026-02-01T10:00:00Z', notes } as any))
      .rejects.toBeInstanceOf(ForbiddenException);
    expectNoWrites(prisma);
  });

  it('ASSISTANT puede cerrar una sesión: respuesta sin notas y escritura acotada al workspace', async () => {
    const prisma = sessionsPrisma();
    const result: any = await new SessionsService(prisma).close('ws-1', assistant, 'sess-1', 'CANCELLED');
    expect(result).not.toHaveProperty('notes');
    expect(result).not.toHaveProperty('internalSummary');
    expect(prisma.session.update).not.toHaveBeenCalled();
    expect(prisma.session.updateMany.mock.calls[0][0].where).toMatchObject({ id: 'sess-1', workspaceId: 'ws-1' });
    // Aviso al profesional: texto genérico guardado, sin notas ni nombre del paciente.
    const notice = prisma.notification.createMany.mock.calls[0][0].data[0];
    expect(notice).toMatchObject({ workspaceId: 'ws-1', audience: 'PROFESSIONAL', userId: 'therapist-1', title: 'Cita cancelada' });
    expect(JSON.stringify(notice)).not.toMatch(/notes|internalSummary|Ficticio/);
  });

  it('el THERAPIST autor que trata al paciente en PATCH /sessions/:id/notes escribe acotado al workspace', async () => {
    const prisma = treating(sessionsPrisma(), therapist);
    await new SessionsService(prisma).updateNotes('ws-1', therapist, 'sess-1', { notes: 'Nota ficticia' } as any);
    expect(prisma.session.update).not.toHaveBeenCalled();
    expect(prisma.session.updateMany.mock.calls[0][0].where).toMatchObject({ id: 'sess-1', workspaceId: 'ws-1' });
  });

  it('OWNER (aunque trate al paciente) no escribe las notas de la sesión de otro profesional → 403', async () => {
    const prisma = treating(sessionsPrisma(), owner);
    await expect(new SessionsService(prisma).updateNotes('ws-1', owner, 'sess-1', { notes: 'Nota ficticia' } as any)).rejects.toBeInstanceOf(ForbiddenException);
    expect(prisma.session.updateMany).not.toHaveBeenCalled();
    expect(prisma.auditLog.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ action: 'CLINICAL_ACCESS_DENIED' }) }));
  });
});
