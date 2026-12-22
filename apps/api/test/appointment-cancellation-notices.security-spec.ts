import { SessionsService } from '../src/sessions/sessions.service';
import { ClinicalProcessesService } from '../src/clinical-processes/clinical-processes.service';
import { AppointmentRequestsService } from '../src/scheduling/appointment-requests.service';
import { NotificationsService } from '../src/notifications/notifications.service';
import { encryptField } from '../src/common/crypto/field-encryption';
import { fakeClinicalDb } from './support/fake-clinical-db';

/**
 * Aviso de cita cancelada en el portal del paciente. Reglas:
 *  - Solo si la consulta cancela una cita futura; realizada, no presentada o pasada → sin aviso.
 *  - Texto con día y hora en la zona del espacio; sin quién, por qué, profesional, proceso ni tipo.
 *  - Cerrar un proceso → un solo aviso, sin fechas ni mención del cierre.
 *  - Aceptar la cancelación que pidió el paciente → solo el aviso de solicitud respondida.
 *  - Cancelación, cierre de solicitudes, auditoría y aviso: misma transacción. Nunca correo ni SMS.
 *  - Lo lee solo ese paciente (o su tutor) en su espacio.
 * Datos 100 % ficticios. Las carreras contra PostgreSQL real están en citas-portal-db.security-spec.ts.
 */
const WS = 'ws-1';
const WS2 = 'ws-2';
const DAY = 86_400_000;
// 14 de enero de 2027, 09:00 UTC = 10:00 en Madrid. El reloj se fija antes: no depende del día.
const NOW = new Date('2026-12-22T09:00:00Z');
const START = new Date('2027-01-14T09:00:00Z');
const plus = (d: Date, minutes: number) => new Date(d.getTime() + minutes * 60_000);
const SECRETS = ['MARK-NOTA', 'MARK-RESUMEN', 'Proceso ficticio', 'INDIVIDUAL', 'Profesional', 't-a', 'proc-', 'recepcion', 'cierr', 'terapia'];

type Role = 'THERAPIST' | 'OWNER' | 'ADMIN' | 'ASSISTANT';
const actor = (sub: string, role: Role, workspaceId = WS) => ({ sub, role, workspaceId, email: `${sub}@example.com` }) as any;
const reception = actor('recepcion', 'ASSISTANT');
const therapist = actor('t-a', 'THERAPIST');

beforeEach(() => { jest.useFakeTimers({ now: NOW, doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] }); });
afterEach(() => { jest.useRealTimers(); });

function seed(extra: { appointmentRequest?: any[]; session?: any[]; timeZone?: string } = {}) {
  const member = (userId: string, role: Role, isClinician: boolean, workspaceId = WS) => ({ id: `m-${userId}`, workspaceId, userId, role, isClinician });
  const proc = (id: string, therapistId: string, patientId: string, workspaceId = WS) => ({
    id, workspaceId, patientId, therapistId, status: 'ACTIVE', title: 'Proceso ficticio', consultationReason: null, goals: null, internalNotes: null,
    modality: 'ONLINE', frequency: 'WEEKLY', startedAt: new Date('2026-01-01'), endedAt: null, pausedAt: null, createdAt: new Date('2026-01-01'), updatedAt: new Date('2026-01-01'),
  });
  const ses = (id: string, startsAt: Date, more: Record<string, unknown> = {}) => ({
    id, workspaceId: WS, patientId: 'pat-1', therapistId: 't-a', clinicalProcessId: 'proc-a', startsAt, endsAt: plus(startsAt, 50),
    status: 'SCHEDULED', type: 'INDIVIDUAL', location: null, videoCallUrl: null, notes: encryptField('MARK-NOTA'), internalSummary: encryptField('MARK-RESUMEN'),
    createdAt: new Date('2026-01-01'), updatedAt: new Date('2026-01-01'), ...more,
  });
  const account = (id: string, patientId: string, workspaceId: string, accessorType: string, isActive = true) => ({ id, patientId, workspaceId, accessorType, isActive });
  return fakeClinicalDb({
    workspace: [{ id: WS, timeZone: extra.timeZone ?? 'Europe/Madrid' }, { id: WS2, timeZone: 'Europe/Madrid' }],
    workspaceMember: [
      member('t-a', 'THERAPIST', true), member('t-b', 'THERAPIST', true), member('owner', 'OWNER', false), member('recepcion', 'ASSISTANT', false),
      member('owner-ws2', 'OWNER', false, WS2), member('t-ws2', 'THERAPIST', true, WS2),
    ],
    patient: [
      { id: 'pat-1', workspaceId: WS, firstName: 'Paciente', lastName: 'Ficticio', status: 'ACTIVE', deletedAt: null },
      { id: 'pat-2', workspaceId: WS, firstName: 'Otra', lastName: 'Ficticia', status: 'ACTIVE', deletedAt: null },
      { id: 'pat-ws2', workspaceId: WS2, firstName: 'Ajeno', lastName: 'Ficticio', status: 'ACTIVE', deletedAt: null },
    ],
    clinicalProcess: [proc('proc-a', 't-a', 'pat-1'), proc('proc-b', 't-b', 'pat-1'), proc('proc-2', 't-a', 'pat-2'), proc('proc-ws2', 't-ws2', 'pat-ws2', WS2)],
    session: [
      ses('ses-1', START),
      ses('ses-past', new Date(NOW.getTime() - 2 * DAY)),
      ses('ses-pat2', plus(START, 120), { patientId: 'pat-2', clinicalProcessId: 'proc-2' }),
      { ...ses('ses-ws2', START), workspaceId: WS2, patientId: 'pat-ws2', therapistId: 't-ws2', clinicalProcessId: 'proc-ws2' },
      ...(extra.session ?? []).map((s) => ses(s.id, s.startsAt, s)),
    ],
    appointmentRequest: extra.appointmentRequest ?? [],
    patientPortalAccount: [
      account('acc-1', 'pat-1', WS, 'PATIENT'), account('acc-1-tutor', 'pat-1', WS, 'GUARDIAN'), account('acc-1-revocada', 'pat-1', WS, 'GUARDIAN', false),
      account('acc-2', 'pat-2', WS, 'PATIENT'), account('acc-ws2', 'pat-ws2', WS2, 'PATIENT'),
    ],
  } as any);
}

const request = (id: string, type: 'NEW' | 'RESCHEDULE' | 'CANCEL', more: Record<string, unknown> = {}) => ({
  id, workspaceId: WS, patientId: 'pat-1', therapistId: 't-a', clinicalProcessId: 'proc-a', sessionId: type === 'NEW' ? null : 'ses-1', type, status: 'PENDING',
  startsAt: type === 'CANCEL' ? null : plus(START, 24 * 60), endsAt: type === 'CANCEL' ? null : plus(START, 24 * 60 + 50), heldStartsAt: type === 'CANCEL' ? null : plus(START, 24 * 60),
  requestedByAccountId: 'acc-1', accessorType: 'PATIENT', expiresAt: new Date(START.getTime() - DAY), ...more,
});

const sessions = (p: any) => new SessionsService(p);
const processes = (p: any) => new ClinicalProcessesService(p);
const row = (p: any, model: string, id: string) => p.__store[model].find((r: any) => r.id === id);
const patientNotices = (p: any) => p.__store.notification.filter((n: any) => n.audience === 'PATIENT');
const audits = (p: any, action: string) => p.__store.auditLog.filter((a: any) => a.action === action);

function expectNothingLeavesTheApp(p: any) {
  expect(p.__store.notificationDelivery).toHaveLength(0);
  for (const n of patientNotices(p)) { expect(n.status).toBe('SENT'); expect(n.userId ?? null).toBeNull(); }
}

describe('Cita cancelada por la consulta: aviso en el portal', () => {
  it.each([
    ['recepción', reception], ['OWNER', actor('owner', 'OWNER')], ['su THERAPIST', therapist],
  ])('%s cancela una cita futura: un aviso, texto exacto y nada clínico', async (_label, who) => {
    const p = seed();
    await sessions(p).close(WS, who, 'ses-1', 'CANCELLED' as any);
    expect(row(p, 'session', 'ses-1').status).toBe('CANCELLED');
    const notices = patientNotices(p);
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({
      workspaceId: WS, audience: 'PATIENT', patientId: 'pat-1', type: 'SYSTEM', status: 'SENT', actionUrl: '/portal', title: 'Cita cancelada',
      body: 'Tu cita del jueves 14 de enero, 10:00 se ha cancelado. Si quieres otra, contacta con tu consulta.',
    });
    expect(notices[0].metadata).toBeUndefined();
    for (const secret of SECRETS) expect(JSON.stringify(notices[0])).not.toContain(secret);
    expectNothingLeavesTheApp(p);
  });

  it('la hora es la de la consulta (zona horaria del espacio)', async () => {
    const p = seed({ timeZone: 'Atlantic/Canary' });
    await sessions(p).close(WS, reception, 'ses-1', 'CANCELLED' as any);
    expect(patientNotices(p)[0].body).toContain('jueves 14 de enero, 09:00');
  });

  it.each(['COMPLETED', 'NO_SHOW'])('marcarla como %s no crea aviso al paciente', async (status) => {
    const p = seed();
    await sessions(p).close(WS, reception, 'ses-1', status as any);
    expect(patientNotices(p)).toHaveLength(0);
  });

  it('cancelar una cita pasada no crea aviso, y queda auditado que no lo hubo', async () => {
    const p = seed();
    await sessions(p).close(WS, reception, 'ses-past', 'CANCELLED' as any);
    expect(row(p, 'session', 'ses-past').status).toBe('CANCELLED');
    expect(patientNotices(p)).toHaveLength(0);
    expect(audits(p, 'SESSION_STATUS_CHANGED')[0].metadata).toMatchObject({ patientPortalNotice: false });
  });

  it('cancelar dos veces: la segunda falla y no hay segundo aviso', async () => {
    const p = seed();
    await sessions(p).close(WS, reception, 'ses-1', 'CANCELLED' as any);
    await expect(sessions(p).close(WS, reception, 'ses-1', 'CANCELLED' as any)).rejects.toMatchObject({ status: 400 });
    expect(patientNotices(p)).toHaveLength(1);
  });

  it('lo leen el paciente y su tutor; no una cuenta revocada, otro paciente ni otro espacio', async () => {
    const p = seed();
    await sessions(p).close(WS, reception, 'ses-1', 'CANCELLED' as any);
    const read = (workspaceId: string, patientId: string, portalAccountId: string) => new NotificationsService(p).listPatient({ workspaceId, patientId, portalAccountId });
    for (const account of ['acc-1', 'acc-1-tutor']) expect((await read(WS, 'pat-1', account)).map((n: any) => n.title)).toEqual(['Cita cancelada']);
    await expect(read(WS, 'pat-1', 'acc-1-revocada')).rejects.toMatchObject({ status: 403 });
    expect(await read(WS, 'pat-2', 'acc-2')).toHaveLength(0);
    expect(await read(WS2, 'pat-ws2', 'acc-ws2')).toHaveLength(0);
    // Un token de otro paciente o de otro espacio no puede pedir los avisos de pat-1.
    await expect(read(WS, 'pat-1', 'acc-2')).rejects.toMatchObject({ status: 403 });
    await expect(read(WS2, 'pat-1', 'acc-1')).rejects.toMatchObject({ status: 403 });
  });

  it('otro espacio u otro THERAPIST no pueden cancelarla: ni cambio, ni aviso, ni solicitudes cerradas', async () => {
    const p = seed({ appointmentRequest: [request('req-1', 'RESCHEDULE')] });
    await expect(sessions(p).close(WS2, actor('owner-ws2', 'OWNER', WS2), 'ses-1', 'CANCELLED' as any)).rejects.toMatchObject({ status: 404 });
    await expect(sessions(p).close(WS, actor('t-b', 'THERAPIST'), 'ses-1', 'CANCELLED' as any)).rejects.toMatchObject({ status: 403 });
    expect(row(p, 'session', 'ses-1').status).toBe('SCHEDULED');
    expect(row(p, 'appointmentRequest', 'req-1').status).toBe('PENDING');
    expect(patientNotices(p)).toHaveLength(0);
  });

  it('si el aviso falla, no se cancela nada (cita, solicitudes y auditoría)', async () => {
    const p = seed({ appointmentRequest: [request('req-1', 'RESCHEDULE')] });
    p.notification.create = jest.fn(async () => { throw new Error('fallo simulado del aviso'); });
    await expect(sessions(p).close(WS, reception, 'ses-1', 'CANCELLED' as any)).rejects.toThrow('fallo simulado del aviso');
    expect(row(p, 'session', 'ses-1').status).toBe('SCHEDULED');
    expect(row(p, 'appointmentRequest', 'req-1').status).toBe('PENDING');
    expect(audits(p, 'SESSION_STATUS_CHANGED')).toHaveLength(0);
    expect(p.__store.notification).toHaveLength(0);
  });

  it('si la auditoría falla, no hay cancelación ni aviso', async () => {
    const p = seed();
    p.auditLog.create = jest.fn(async () => { throw new Error('fallo simulado de auditoría'); });
    await expect(sessions(p).close(WS, reception, 'ses-1', 'CANCELLED' as any)).rejects.toThrow('fallo simulado de auditoría');
    expect(row(p, 'session', 'ses-1').status).toBe('SCHEDULED');
    expect(p.__store.notification).toHaveLength(0);
  });

  it('toma el lock de la agenda del profesional de la cita', async () => {
    const p = seed();
    await sessions(p).close(WS, reception, 'ses-1', 'CANCELLED' as any);
    expect(p.__locks).toContain(`schedule:${WS}:t-a`);
  });
});

describe('Cita cancelada con una petición del portal pendiente', () => {
  it('cambio de hora pendiente: se cierra (rechazada, contacta con la consulta), libera el hueco y hay un solo aviso', async () => {
    const other = request('req-otra', 'RESCHEDULE', { patientId: 'pat-2', sessionId: 'ses-pat2' });
    const foreign = request('req-ws2', 'RESCHEDULE', { workspaceId: WS2 });
    const p = seed({ appointmentRequest: [request('req-1', 'RESCHEDULE'), other, foreign] });
    await sessions(p).close(WS, reception, 'ses-1', 'CANCELLED' as any);
    expect(row(p, 'appointmentRequest', 'req-1')).toMatchObject({ status: 'REJECTED', rejectionReason: 'CONTACT_PRACTICE', heldStartsAt: null, resolvedById: 'recepcion' });
    // Ni la de otro paciente ni la de otro espacio (aunque apunte al mismo id de cita).
    expect(row(p, 'appointmentRequest', 'req-otra').status).toBe('PENDING');
    expect(row(p, 'appointmentRequest', 'req-ws2').status).toBe('PENDING');
    expect(patientNotices(p).map((n: any) => n.title)).toEqual(['Cita cancelada']);
    expect(audits(p, 'APPOINTMENT_REQUEST_REJECTED')[0]).toMatchObject({ workspaceId: WS, actorId: 'recepcion', entityId: 'req-1', metadata: { cause: 'SESSION_CANCELLED_BY_STAFF' } });
    expect(audits(p, 'SESSION_STATUS_CHANGED')[0].metadata).toEqual({ from: 'SCHEDULED', to: 'CANCELLED', patientPortalNotice: true, closedRequestIds: ['req-1'] });
    expectNothingLeavesTheApp(p);
  });

  it('cancelación pendiente: se cierra como aprobada (la cita está cancelada) y hay un solo aviso', async () => {
    const p = seed({ appointmentRequest: [request('req-1', 'CANCEL')] });
    await sessions(p).close(WS, reception, 'ses-1', 'CANCELLED' as any);
    expect(row(p, 'appointmentRequest', 'req-1')).toMatchObject({ status: 'APPROVED', resolvedById: 'recepcion' });
    expect(row(p, 'appointmentRequest', 'req-1').rejectionReason ?? null).toBeNull();
    expect(patientNotices(p).map((n: any) => n.title)).toEqual(['Cita cancelada']);
    expect(audits(p, 'APPOINTMENT_REQUEST_APPROVED')).toHaveLength(1);
  });

  it('aceptar la cancelación que pidió el paciente: solo el aviso de solicitud respondida', async () => {
    const p = seed({ appointmentRequest: [request('req-1', 'CANCEL')] });
    await new AppointmentRequestsService(p).approve(reception, 'req-1');
    expect(row(p, 'session', 'ses-1').status).toBe('CANCELLED');
    expect(patientNotices(p).map((n: any) => n.title)).toEqual(['Solicitud de cita respondida']);
    expectNothingLeavesTheApp(p);
  });
});

describe('Cierre de un proceso con citas futuras: un solo aviso', () => {
  const second = { id: 'ses-1b', startsAt: plus(START, 7 * 24 * 60) };

  it.each(['CLOSED', 'DISCHARGED'])('%s con varias citas y peticiones pendientes: un aviso, sin mencionar el cierre', async (status) => {
    const p = seed({ session: [second], appointmentRequest: [request('req-1', 'RESCHEDULE'), request('req-2', 'NEW')] });
    await processes(p).changeStatus(WS, therapist, 'proc-a', status as any, { cancelFutureSessions: true });
    expect(row(p, 'session', 'ses-1').status).toBe('CANCELLED');
    expect(row(p, 'session', 'ses-1b').status).toBe('CANCELLED');
    expect(p.__store.appointmentRequest.every((r: any) => r.status === 'REJECTED')).toBe(true);
    const notices = patientNotices(p);
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({ workspaceId: WS, patientId: 'pat-1', title: 'Citas canceladas', body: 'Se han cancelado tus próximas citas. Tu solicitud de cita nueva no se ha podido aceptar. Contacta con tu consulta si tienes dudas.' });
    for (const secret of [...SECRETS, 'proceso', 'alta']) expect(JSON.stringify(notices[0])).not.toContain(secret);
    expect(audits(p, 'CLINICAL_PROCESS_STATUS_CHANGED')[0].metadata).toMatchObject({ cancelledFutureSessions: 2, patientPortalNotice: true });
    expectNothingLeavesTheApp(p);
  });

  const otherProfessional = { id: 'ses-b', startsAt: plus(START, 300), therapistId: 't-b', clinicalProcessId: 'proc-b' };
  it.each([
    ['una cita, sin otras', [], 'Cita cancelada', 'Se ha cancelado tu próxima cita. Contacta con tu consulta si tienes dudas.'],
    ['una cita, con otras', [otherProfessional], 'Cita cancelada', 'Se ha cancelado una de tus próximas citas. Las demás siguen en «Próximas citas». Contacta con tu consulta si tienes dudas.'],
    ['varias citas, sin otras', [second], 'Citas canceladas', 'Se han cancelado tus próximas citas. Contacta con tu consulta si tienes dudas.'],
    ['varias citas, con otras', [second, otherProfessional], 'Citas canceladas', 'Se han cancelado algunas de tus próximas citas. Las demás siguen en «Próximas citas». Contacta con tu consulta si tienes dudas.'],
  ])('texto exacto: %s', async (_label, session, title, body) => {
    const p = seed({ session });
    await processes(p).changeStatus(WS, therapist, 'proc-a', 'CLOSED' as any, { cancelFutureSessions: true });
    expect(patientNotices(p).map((n: any) => ({ title: n.title, body: n.body }))).toEqual([{ title, body }]);
    if (session.includes(otherProfessional)) expect(row(p, 'session', 'ses-b').status).toBe('SCHEDULED');
    expectNothingLeavesTheApp(p);

    // Con una petición de cita nueva pendiente: sigue siendo un solo aviso, que además lo dice.
    const q = seed({ session, appointmentRequest: [request('req-new', 'NEW')] });
    await processes(q).changeStatus(WS, therapist, 'proc-a', 'CLOSED' as any, { cancelFutureSessions: true });
    expect(row(q, 'appointmentRequest', 'req-new').status).toBe('REJECTED');
    const withNew = body.replace('Contacta con', 'Tu solicitud de cita nueva no se ha podido aceptar. Contacta con');
    expect(patientNotices(q).map((n: any) => ({ title: n.title, body: n.body }))).toEqual([{ title, body: withNew }]);
    expectNothingLeavesTheApp(q);
  });

  it.each([
    ['otro cambio pedido', [request('req-1', 'RESCHEDULE')]],
    ['una cita nueva ya resuelta', [request('req-1', 'NEW', { status: 'CANCELLED', heldStartsAt: null })]],
    ['una cita nueva pedida a otro profesional', [request('req-1', 'NEW', { therapistId: 't-b', clinicalProcessId: 'proc-b' })]],
    ['una cita nueva de otro paciente', [request('req-1', 'NEW', { patientId: 'pat-2', clinicalProcessId: 'proc-2' })]],
  ])('sin rechazar ninguna cita nueva (%s) el aviso no lo menciona', async (_label, appointmentRequest) => {
    const p = seed({ appointmentRequest });
    await processes(p).changeStatus(WS, therapist, 'proc-a', 'CLOSED' as any, { cancelFutureSessions: true });
    expect(patientNotices(p).map((n: any) => n.body)).toEqual(['Se ha cancelado tu próxima cita. Contacta con tu consulta si tienes dudas.']);
  });

  it('si otra persona resuelve la cita nueva justo antes, el aviso no dice que se ha rechazado', async () => {
    const p = seed({ appointmentRequest: [request('req-1', 'NEW')] });
    const find = p.appointmentRequest.findMany.bind(p.appointmentRequest);
    p.appointmentRequest.findMany = async (args: any) => {
      const rows = (await find(args)).map((r: any) => ({ ...r }));
      if (args.where?.clinicalProcessId === 'proc-a') row(p, 'appointmentRequest', 'req-1').status = 'CANCELLED';
      return rows;
    };
    await processes(p).changeStatus(WS, therapist, 'proc-a', 'CLOSED' as any, { cancelFutureSessions: true });
    expect(row(p, 'appointmentRequest', 'req-1').status).toBe('CANCELLED');
    expect(patientNotices(p).map((n: any) => n.body)).toEqual(['Se ha cancelado tu próxima cita. Contacta con tu consulta si tienes dudas.']);
  });

  it('cancelación pendiente sobre una cita que se cancela: Aprobada, auditada y un solo aviso', async () => {
    const p = seed({ session: [second], appointmentRequest: [request('req-1', 'CANCEL'), request('req-2', 'RESCHEDULE', { sessionId: 'ses-1b' })] });
    await processes(p).changeStatus(WS, therapist, 'proc-a', 'CLOSED' as any, { cancelFutureSessions: true });
    expect(row(p, 'appointmentRequest', 'req-1')).toMatchObject({ status: 'APPROVED', resolvedById: 't-a' });
    expect(row(p, 'appointmentRequest', 'req-1').rejectionReason ?? null).toBeNull();
    expect(row(p, 'appointmentRequest', 'req-2')).toMatchObject({ status: 'REJECTED', rejectionReason: 'CONTACT_PRACTICE', heldStartsAt: null });
    expect(patientNotices(p).map((n: any) => n.title)).toEqual(['Citas canceladas']);
    expect(audits(p, 'APPOINTMENT_REQUEST_APPROVED').map((a: any) => [a.entityId, a.workspaceId, a.metadata])).toEqual([
      ['req-1', WS, { patientId: 'pat-1', therapistId: 't-a', type: 'CANCEL', cause: 'CLINICAL_PROCESS_CLOSED', clinicalProcessId: 'proc-a', sessionId: 'ses-1' }],
    ]);
    expect(audits(p, 'APPOINTMENT_REQUEST_REJECTED').map((a: any) => a.entityId)).toEqual(['req-2']);
  });

  it.each(['CANCEL', 'RESCHEDULE'] as const)('petición %s sobre una cita que sigue en pie: Rechazada y conserva su aviso', async (type) => {
    // ses-past ya empezó y sigue programada: el cierre no la cancela.
    const p = seed({ appointmentRequest: [request('req-1', type, { sessionId: 'ses-past' })] });
    await processes(p).changeStatus(WS, therapist, 'proc-a', 'CLOSED' as any, { cancelFutureSessions: true });
    expect(row(p, 'session', 'ses-past').status).toBe('SCHEDULED');
    expect(row(p, 'appointmentRequest', 'req-1')).toMatchObject({ status: 'REJECTED', rejectionReason: 'CONTACT_PRACTICE' });
    expect(patientNotices(p).map((n: any) => n.title).sort()).toEqual(['Cita cancelada', 'Solicitud de cita respondida']);
    expect(audits(p, 'APPOINTMENT_REQUEST_APPROVED')).toHaveLength(0);
  });

  it('pausar no cancela citas: la cancelación pendiente queda Rechazada, con su aviso', async () => {
    const p = seed({ appointmentRequest: [request('req-1', 'CANCEL')] });
    await processes(p).changeStatus(WS, therapist, 'proc-a', 'PAUSED' as any);
    expect(row(p, 'session', 'ses-1').status).toBe('SCHEDULED');
    expect(row(p, 'appointmentRequest', 'req-1').status).toBe('REJECTED');
    expect(patientNotices(p).map((n: any) => n.title)).toEqual(['Solicitud de cita respondida']);
  });

  it('sin citas futuras: no hay aviso de citas canceladas y las peticiones conservan el suyo', async () => {
    const p = seed({ appointmentRequest: [request('req-2', 'NEW')] });
    row(p, 'session', 'ses-1').status = 'COMPLETED';
    await processes(p).changeStatus(WS, therapist, 'proc-a', 'CLOSED' as any);
    expect(patientNotices(p).map((n: any) => n.title)).toEqual(['Solicitud de cita respondida']);
  });

  it('sin confirmar la cancelación (409) no cambia nada ni hay aviso', async () => {
    const p = seed({ appointmentRequest: [request('req-1', 'RESCHEDULE')] });
    await expect(processes(p).changeStatus(WS, therapist, 'proc-a', 'CLOSED' as any)).rejects.toMatchObject({ status: 409 });
    expect(row(p, 'appointmentRequest', 'req-1').status).toBe('PENDING');
    expect(patientNotices(p)).toHaveLength(0);
  });

  it('si el aviso falla, el proceso sigue activo y las citas programadas', async () => {
    const p = seed({ session: [second] });
    p.notification.create = jest.fn(async () => { throw new Error('fallo simulado del aviso'); });
    await expect(processes(p).changeStatus(WS, therapist, 'proc-a', 'CLOSED' as any, { cancelFutureSessions: true })).rejects.toThrow('fallo simulado del aviso');
    expect(row(p, 'clinicalProcess', 'proc-a').status).toBe('ACTIVE');
    expect(row(p, 'session', 'ses-1').status).toBe('SCHEDULED');
    expect(audits(p, 'SESSION_STATUS_CHANGED')).toHaveLength(0);
  });
});
