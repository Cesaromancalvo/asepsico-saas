import { PrismaClient } from '@prisma/client';
import { RegistrationService } from '../src/auth/registration.service';
import { hashInviteToken } from '../src/auth/invite-token.util';
import { ClinicalProcessesService } from '../src/clinical-processes/clinical-processes.service';
import { getCurrentLegalDocuments } from '../src/legal/legal-documents';
import { SAMPLE_BOOKING_WINDOWS } from '../src/sample-data/sample-booking';
import { SampleDataGuideService } from '../src/sample-data/sample-data-guide.service';
import { loadSampleData } from '../src/sample-data/sample-data-loader';
import { SampleDataService } from '../src/sample-data/sample-data.service';
import { AppointmentRequestsService } from '../src/scheduling/appointment-requests.service';
import { AVAILABILITY_DEFAULTS, AvailabilityService } from '../src/scheduling/availability.service';
import { PortalBookingService } from '../src/scheduling/portal-booking.service';
import { SessionsService } from '../src/sessions/sessions.service';

/**
 * Citas desde el portal contra PostgreSQL REAL:
 *  - aviso de cita cancelada: atomicidad y carreras (cancelar × cancelar, × aprobar, × pedir desde el
 *    portal, × cerrar el proceso);
 *  - petición de citas activada SOLO en el espacio de prueba, y deshecha al borrar los datos de ejemplo.
 *
 * Como los demás *-db: solo con RACE_DATABASE_URL (BD DESECHABLE ya migrada); con
 * RACE_DATABASE_REQUIRED=1 su ausencia hace fallar la suite. Datos 100 % ficticios.
 */
const url = process.env.RACE_DATABASE_URL;
if (process.env.RACE_DATABASE_REQUIRED === '1' && !url) {
  throw new Error('RACE_DATABASE_REQUIRED=1 pero RACE_DATABASE_URL no está definida: el test de citas del portal no puede omitirse aquí.');
}
const describeDb = url ? describe : describe.skip;
jest.setTimeout(180_000);

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const run = `citas-portal-${Date.now()}`;
let seq = 0;

describeDb('Aviso de cita cancelada (PostgreSQL real)', () => {
  let prisma: PrismaClient;
  const ids: Record<string, string> = {};
  const therapist = () => ({ sub: ids.therapist, workspaceId: ids.ws, role: 'THERAPIST', email: 't@example.com' }) as any;
  const reception = () => ({ sub: ids.reception, workspaceId: ids.ws, role: 'ASSISTANT', email: 'r@example.com' }) as any;

  beforeAll(async () => {
    prisma = new PrismaClient({ datasourceUrl: url });
    ids.ws = (await prisma.workspace.create({ data: { name: `Consulta ficticia ${run}` } })).id;
    for (const [key, role] of [['therapist', 'THERAPIST'], ['reception', 'ASSISTANT']] as const) {
      const user = await prisma.user.create({ data: { email: `${key}-${run}@example.test`, passwordHash: 'hash-ficticio', firstName: key, lastName: 'Ficticio' } });
      await prisma.workspaceMember.create({ data: { workspaceId: ids.ws, userId: user.id, role, isClinician: role === 'THERAPIST' } });
      ids[key] = user.id;
    }
    await prisma.therapistAvailability.create({ data: { workspaceId: ids.ws, therapistId: ids.therapist, portalBookingEnabled: true } });
  });
  afterAll(async () => { await prisma?.$disconnect(); });

  /** Paciente nuevo con proceso activo y una cita: cada ronda es independiente. */
  async function scenario() {
    const n = ++seq;
    const patient = await prisma.patient.create({ data: { workspaceId: ids.ws, firstName: 'Paciente', lastName: `Ficticio ${n}` } });
    const process = await prisma.clinicalProcess.create({ data: { workspaceId: ids.ws, patientId: patient.id, therapistId: ids.therapist, title: 'Proceso ficticio' } });
    const startsAt = new Date(Math.ceil(Date.now() / HOUR) * HOUR + (n + 3) * DAY);
    const session = await prisma.session.create({ data: { workspaceId: ids.ws, patientId: patient.id, therapistId: ids.therapist, clinicalProcessId: process.id, startsAt, endsAt: new Date(startsAt.getTime() + 50 * 60_000) } });
    const account = await prisma.patientPortalAccount.create({ data: { workspaceId: ids.ws, patientId: patient.id, accessorType: 'PATIENT', email: `p${n}-${run}@example.test`, passwordHash: 'hash-ficticio' } });
    return { patientId: patient.id, processId: process.id, sessionId: session.id, portal: { portalAccountId: account.id, patientId: patient.id, workspaceId: ids.ws, accessorType: 'PATIENT' as const } };
  }
  const titles = async (patientId: string) => (await prisma.notification.findMany({ where: { workspaceId: ids.ws, patientId, audience: 'PATIENT' }, orderBy: { createdAt: 'asc' } })).map((n) => n.title);
  const pending = (patientId: string) => prisma.appointmentRequest.count({ where: { workspaceId: ids.ws, patientId, status: 'PENDING' } });
  /** Solo rechazos de negocio (4xx): nunca un interbloqueo ni un error de la base de datos. */
  const expectCleanFailures = (results: PromiseSettledResult<unknown>[]) => {
    for (const r of results) if (r.status === 'rejected') expect([400, 404, 409]).toContain((r.reason as any)?.getStatus?.());
  };

  it('si el aviso al paciente falla, PostgreSQL deshace la cancelación, la petición cerrada y la auditoría', async () => {
    const s = await scenario();
    await new PortalBookingService(prisma as any).cancelRequest(s.portal, { sessionId: s.sessionId });
    const failing: any = new Proxy(prisma, {
      get(target: any, key) {
        if (key !== '$transaction') return target[key];
        return (cb: any) => target.$transaction((tx: any) => cb(new Proxy(tx, {
          get: (inner: any, k) => (k === 'notification' ? { create: async () => { throw new Error('fallo simulado del aviso'); } } : inner[k]),
        })));
      },
    });
    await expect(new SessionsService(failing).close(ids.ws, reception(), s.sessionId, 'CANCELLED' as any)).rejects.toThrow('fallo simulado del aviso');
    expect((await prisma.session.findUniqueOrThrow({ where: { id: s.sessionId } })).status).toBe('SCHEDULED');
    expect(await pending(s.patientId)).toBe(1);
    expect(await prisma.auditLog.count({ where: { workspaceId: ids.ws, entityId: s.sessionId, action: 'SESSION_STATUS_CHANGED' } })).toBe(0);
  });

  it('cancelar dos veces a la vez: una sola cancelación y un solo aviso, sin entregas en cola', async () => {
    for (let i = 0; i < 8; i += 1) {
      const s = await scenario();
      const results = await Promise.allSettled([1, 2, 3].map(() => new SessionsService(prisma as any).close(ids.ws, reception(), s.sessionId, 'CANCELLED' as any)));
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      expectCleanFailures(results);
      expect(await titles(s.patientId)).toEqual(['Cita cancelada']);
      expect(await prisma.notificationDelivery.count({ where: { notification: { patientId: s.patientId, audience: 'PATIENT' } } })).toBe(0);
    }
  });

  it('cancelar y aceptar a la vez la cancelación pedida: un solo aviso y nada en curso', async () => {
    for (let i = 0; i < 10; i += 1) {
      const s = await scenario();
      const request = await new PortalBookingService(prisma as any).cancelRequest(s.portal, { sessionId: s.sessionId });
      const results = await Promise.allSettled([
        new SessionsService(prisma as any).close(ids.ws, reception(), s.sessionId, 'CANCELLED' as any),
        new AppointmentRequestsService(prisma as any).approve(therapist(), request.id),
      ]);
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      expectCleanFailures(results);
      expect(await titles(s.patientId)).toHaveLength(1);
      expect((await prisma.appointmentRequest.findUniqueOrThrow({ where: { id: request.id } })).status).toBe('APPROVED');
    }
  });

  it('cancelar mientras el paciente pide algo sobre esa cita: nunca queda una petición en curso', async () => {
    for (let i = 0; i < 10; i += 1) {
      const s = await scenario();
      const results = await Promise.allSettled([
        new PortalBookingService(prisma as any).cancelRequest(s.portal, { sessionId: s.sessionId }),
        new SessionsService(prisma as any).close(ids.ws, reception(), s.sessionId, 'CANCELLED' as any),
      ]);
      expect(results[1].status).toBe('fulfilled');
      expectCleanFailures(results);
      expect(await pending(s.patientId)).toBe(0);
      expect(await titles(s.patientId)).toEqual(['Cita cancelada']);
    }
  });

  it('cerrar el proceso con una cancelación pedida: Aprobada y un solo aviso', async () => {
    const s = await scenario();
    const request = await new PortalBookingService(prisma as any).cancelRequest(s.portal, { sessionId: s.sessionId });
    await new ClinicalProcessesService(prisma as any).changeStatus(ids.ws, therapist(), s.processId, 'CLOSED', { cancelFutureSessions: true });
    expect(await prisma.appointmentRequest.findUniqueOrThrow({ where: { id: request.id } })).toMatchObject({ status: 'APPROVED', rejectionReason: null, resolvedById: ids.therapist });
    expect(await titles(s.patientId)).toEqual(['Cita cancelada']);
    expect(await prisma.auditLog.count({ where: { workspaceId: ids.ws, entityId: request.id, action: 'APPOINTMENT_REQUEST_APPROVED' } })).toBe(1);
    expect(await prisma.auditLog.count({ where: { workspaceId: ids.ws, entityId: request.id, action: 'APPOINTMENT_REQUEST_REJECTED' } })).toBe(0);
  });

  it.each([true, false])('cerrar el proceso con una cita futura (petición de cita nueva pendiente: %s): un solo aviso, que lo dice solo si la había', async (withNew) => {
    const s = await scenario();
    if (withNew) {
      const session = await prisma.session.findUniqueOrThrow({ where: { id: s.sessionId } });
      const startsAt = new Date(session.startsAt.getTime() + 3 * 3_600_000);
      await prisma.appointmentRequest.create({
        data: {
          workspaceId: ids.ws, patientId: s.patientId, therapistId: ids.therapist, clinicalProcessId: s.processId, type: 'NEW', status: 'PENDING',
          startsAt, endsAt: new Date(startsAt.getTime() + 50 * 60_000), heldStartsAt: startsAt, requestedByAccountId: s.portal.portalAccountId, accessorType: 'PATIENT', expiresAt: startsAt,
        },
      });
    }
    await new ClinicalProcessesService(prisma as any).changeStatus(ids.ws, therapist(), s.processId, 'CLOSED', { cancelFutureSessions: true });
    expect(await pending(s.patientId)).toBe(0);
    expect(await prisma.appointmentRequest.count({ where: { workspaceId: ids.ws, patientId: s.patientId, status: 'REJECTED' } })).toBe(withNew ? 1 : 0);
    const notices = await prisma.notification.findMany({ where: { workspaceId: ids.ws, patientId: s.patientId, audience: 'PATIENT' }, select: { title: true, body: true, deliveries: true } });
    expect(notices).toEqual([{
      title: 'Cita cancelada', deliveries: [],
      body: `Se ha cancelado tu próxima cita. ${withNew ? 'Tu solicitud de cita nueva no se ha podido aceptar. ' : ''}Contacta con tu consulta si tienes dudas.`,
    }]);
  });

  it('cerrar el proceso con una petición sobre una cita que sigue en pie: Rechazada, con su aviso', async () => {
    const s = await scenario();
    const request = await new PortalBookingService(prisma as any).cancelRequest(s.portal, { sessionId: s.sessionId });
    // La cita ya ha empezado y sigue programada: el cierre no la cancela.
    await prisma.session.update({ where: { id: s.sessionId }, data: { startsAt: new Date(Date.now() - 10 * 60_000), endsAt: new Date(Date.now() + 40 * 60_000) } });
    const later = new Date(Date.now() + 200 * DAY);
    const future = await prisma.session.create({ data: { workspaceId: ids.ws, patientId: s.patientId, therapistId: ids.therapist, clinicalProcessId: s.processId, startsAt: later, endsAt: new Date(later.getTime() + 50 * 60_000) } });
    await new ClinicalProcessesService(prisma as any).changeStatus(ids.ws, therapist(), s.processId, 'CLOSED', { cancelFutureSessions: true });
    const status = async (id: string) => (await prisma.session.findUniqueOrThrow({ where: { id } })).status;
    expect([await status(s.sessionId), await status(future.id)]).toEqual(['SCHEDULED', 'CANCELLED']);
    expect(await prisma.appointmentRequest.findUniqueOrThrow({ where: { id: request.id } })).toMatchObject({ status: 'REJECTED', rejectionReason: 'CONTACT_PRACTICE' });
    expect((await titles(s.patientId)).sort()).toEqual(['Cita cancelada', 'Solicitud de cita respondida']);
  });

  it('cancelar la cita y cerrar el proceso a la vez: un solo aviso por la cita', async () => {
    for (let i = 0; i < 10; i += 1) {
      const s = await scenario();
      const results = await Promise.allSettled([
        new SessionsService(prisma as any).close(ids.ws, reception(), s.sessionId, 'CANCELLED' as any),
        new ClinicalProcessesService(prisma as any).changeStatus(ids.ws, therapist(), s.processId, 'CLOSED', { cancelFutureSessions: true }),
      ]);
      expectCleanFailures(results);
      expect((await prisma.session.findUniqueOrThrow({ where: { id: s.sessionId } })).status).toBe('CANCELLED');
      expect(await titles(s.patientId)).toHaveLength(1);
    }
  });
});

describeDb('Petición de citas en el espacio de prueba (PostgreSQL real)', () => {
  let prisma: PrismaClient;
  let savedEnv: string | undefined;
  beforeAll(() => { prisma = new PrismaClient({ datasourceUrl: url }); savedEnv = process.env.DEMO_ENVIRONMENT; });
  beforeEach(() => { process.env.DEMO_ENVIRONMENT = 'true'; });
  afterEach(() => { if (savedEnv === undefined) delete process.env.DEMO_ENVIRONMENT; else process.env.DEMO_ENVIRONMENT = savedEnv; });
  afterAll(async () => { await prisma?.$disconnect(); });

  async function space(options: { withSampleData?: boolean; loadedAt?: Date; load?: boolean } = {}) {
    const n = ++seq;
    const user = await prisma.user.create({ data: { email: `titular-${run}-${n}@example.test`, passwordHash: 'hash-ficticio', firstName: 'Titular', lastName: 'Ficticia' } });
    const ws = await prisma.workspace.create({ data: { name: `Consulta ficticia ${run}-${n}` } });
    await prisma.workspaceMember.create({ data: { workspaceId: ws.id, userId: user.id, role: 'OWNER', isClinician: false } });
    const invite = await prisma.registrationInvite.create({
      data: { tokenHash: `${run}-${n}`, email: user.email, expiresAt: new Date(Date.now() + DAY), createdBy: 'test', usedAt: new Date(), usedByUserId: user.id, workspaceId: ws.id, withSampleData: options.withSampleData ?? true },
    });
    const input = { workspaceId: ws.id, ownerUserId: user.id, registrationInviteId: invite.id, now: options.loadedAt };
    if (options.load !== false) await loadSampleData(prisma, input);
    return { workspaceId: ws.id, ownerId: user.id, input, actor: { sub: user.id, workspaceId: ws.id, role: 'OWNER', email: user.email } as any };
  }
  const state = async (workspaceId: string) => ({
    settings: await prisma.therapistAvailability.findMany({ where: { workspaceId } }),
    windows: (await prisma.availabilityWindow.findMany({ where: { workspaceId }, orderBy: [{ weekday: 'asc' }, { startMinute: 'asc' }], select: { weekday: true, startMinute: true, endMinute: true } })),
  });
  const SAMPLE = [...SAMPLE_BOOKING_WINDOWS].sort((a, b) => a.weekday - b.weekday || a.startMinute - b.startMinute);
  async function portalOf(workspaceId: string) {
    const account = await prisma.patientPortalAccount.findFirstOrThrow({ where: { workspaceId } });
    return { portalAccountId: account.id, patientId: account.patientId, workspaceId, accessorType: 'PATIENT' as const };
  }
  const clearedAudit = async (workspaceId: string) => (await prisma.auditLog.findFirstOrThrow({ where: { workspaceId, action: 'SAMPLE_DATA_CLEARED' }, orderBy: { createdAt: 'desc' } })).metadata as any;
  const clear = (s: { workspaceId: string; actor: any }) => new SampleDataService(prisma as any).clear(s.workspaceId, s.actor, {});
  const dtoWith = (over: Record<string, unknown> = {}) => {
    const { portalBookingEnabled: _toggle, ...defaults } = AVAILABILITY_DEFAULTS;
    return { ...defaults, windows: SAMPLE.map((w) => ({ ...w })), ...over } as any;
  };

  it('se activa solo para la titular, con el horario de ejemplo, los ajustes de serie y auditoría en la carga', async () => {
    const s = await space();
    const { settings, windows } = await state(s.workspaceId);
    expect(settings).toHaveLength(1);
    expect(settings[0]).toMatchObject({ ...AVAILABILITY_DEFAULTS, therapistId: s.ownerId, portalBookingEnabled: true });
    expect(windows).toEqual(SAMPLE);
    expect(windows.map((w) => `${w.weekday} ${w.startMinute / 60}-${w.endMinute / 60}`)).toEqual(['1 10-14', '2 10-14', '2 16-19', '3 10-14', '4 10-14', '4 16-19', '5 10-14']);
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { workspaceId: s.workspaceId, action: 'SAMPLE_DATA_LOADED' } });
    expect((audit.metadata as any).portalBooking).toEqual({ enabled: true, therapistId: s.ownerId, windows: 7 });
    // No se precarga ninguna petición: agotaría el tope de una pendiente del paciente de prueba.
    expect(await prisma.appointmentRequest.count({ where: { workspaceId: s.workspaceId } })).toBe(0);
  });

  it.each([0, 1, 3, 9])('entrando %i días después: hay horas libres y una cita que se puede cambiar o cancelar', async (days) => {
    const s = await space({ loadedAt: new Date(Date.now() - days * DAY) });
    await new SampleDataGuideService(prisma as any).redate(s.workspaceId, s.actor, {});
    const portal = await portalOf(s.workspaceId);
    const booking = new PortalBookingService(prisma as any);
    const options = await booking.options(portal);
    expect(options.canBook).toBe(true);
    expect(options.appointments.some((a) => a.changeAllowed)).toBe(true);
    expect((await booking.slots(portal, { therapistId: s.ownerId } as any)).slots.length).toBeGreaterThan(10);
  });

  it('sin configurar nada: pedir, aceptar, rechazar y cancelar funcionan de principio a fin', async () => {
    const s = await space();
    const portal = await portalOf(s.workspaceId);
    const booking = new PortalBookingService(prisma as any);
    const inbox = new AppointmentRequestsService(prisma as any);
    const ask = async (index: number) => {
      const { slots } = await booking.slots(portal, { therapistId: s.ownerId } as any);
      return booking.createRequest(portal, { therapistId: s.ownerId, startsAt: slots[index].startsAt.toISOString() } as any);
    };
    expect((await inbox.approve(s.actor, (await ask(2)).id)).status).toBe('APPROVED');
    expect((await inbox.reject(s.actor, (await ask(4)).id, { reason: 'CONTACT_PRACTICE' } as any)).status).toBe('REJECTED');
    const changeable = (await booking.options(portal)).appointments.find((a) => a.changeAllowed)!;
    const cancel = await booking.cancelRequest(portal, { sessionId: changeable.id });
    expect((await inbox.approve(s.actor, cancel.id)).status).toBe('APPROVED');
    expect((await prisma.session.findUniqueOrThrow({ where: { id: changeable.id } })).status).toBe('CANCELLED');
  });

  describe('fuera del espacio de prueba nace apagada', () => {
    async function register(withSampleData: boolean) {
      const n = ++seq;
      const email = `registro-${run}-${n}@example.test`;
      const token = `token-ficticio-${run}-${n}-0123456789abcdef`;
      await prisma.registrationInvite.create({ data: { tokenHash: hashInviteToken(token), email, expiresAt: new Date(Date.now() + DAY), createdBy: 'test', withSampleData } });
      const auth = { issueSession: async (u: any, w: string, r: string) => ({ user: { id: u.id }, workspaceId: w, role: r }) };
      const result: any = await new RegistrationService(prisma as any, auth as any).register({
        firstName: 'Titular', lastName: 'Ficticia', email, password: 'contrasena-ficticia-larga', workspaceName: `Consulta ficticia ${n}`, isClinician: true, inviteToken: token,
        acceptedTerms: getCurrentLegalDocuments().map((d) => ({ documentType: d.type, version: d.version, textHash: d.textHash })),
      } as any, {});
      return { workspaceId: result.workspaceId as string, userId: result.user.id as string };
    }

    it('control: el mismo registro con invitación y entorno de prueba sí la activa', async () => {
      const { workspaceId } = await register(true);
      expect((await state(workspaceId)).settings.map((x) => x.portalBookingEnabled)).toEqual([true]);
    });

    it.each([
      ['consulta real (DEMO_ENVIRONMENT=false)', true, 'false'], ['DEMO_ENVIRONMENT sin definir', true, undefined],
      ['DEMO_ENVIRONMENT=TRUE', true, 'TRUE'], ['DEMO_ENVIRONMENT=1', true, '1'], ['invitación sin datos de ejemplo', false, 'true'],
    ])('registro en %s: sin ajustes, sin franjas y apagada para la titular', async (_label, withSampleData, env) => {
      if (env === undefined) delete process.env.DEMO_ENVIRONMENT; else process.env.DEMO_ENVIRONMENT = env;
      const { workspaceId, userId } = await register(withSampleData);
      expect(await state(workspaceId)).toEqual({ settings: [], windows: [] });
      const view = await new AvailabilityService(prisma as any).get({ sub: userId, workspaceId, role: 'OWNER', email: 'x@example.test' } as any, userId);
      expect(view.settings.portalBookingEnabled).toBe(false);
      expect(view.windows).toEqual([]);
    });

    it.each([
      ['entorno que no es de prueba', async () => { process.env.DEMO_ENVIRONMENT = 'false'; return space(); }],
      ['invitación sin la marca', () => space({ withSampleData: false })],
      ['invitación de otro espacio', async () => {
        const other = await space({ load: false });
        const s = await space({ load: false });
        await loadSampleData(prisma, { ...s.input, registrationInviteId: other.input.registrationInviteId });
        return s;
      }],
    ])('aunque alguien llamara a la carga directamente (%s), no se activa y consta en la auditoría', async (_label, make) => {
      const s = await make();
      expect(await state(s.workspaceId)).toEqual({ settings: [], windows: [] });
      const audit = await prisma.auditLog.findFirstOrThrow({ where: { workspaceId: s.workspaceId, action: 'SAMPLE_DATA_LOADED' } });
      expect((audit.metadata as any).portalBooking).toEqual({ enabled: false });
    });
  });

  it('un espacio de prueba ya creado no se modifica: ni al volver a cargar, ni al entrar', async () => {
    const s = await space({ load: false });
    await prisma.workspace.update({ where: { id: s.workspaceId }, data: { sampleDataLoadedAt: new Date(Date.now() - 5 * DAY) } });
    expect(await loadSampleData(prisma, s.input)).toEqual({ loaded: false, reason: 'ALREADY_LOADED' });
    await new SampleDataGuideService(prisma as any).redate(s.workspaceId, s.actor, {});
    expect(await state(s.workspaceId)).toEqual({ settings: [], windows: [] });
  });

  describe('al borrar los datos de ejemplo', () => {
    it('horario sin tocar: se borra, se apaga y queda auditado; el de otro espacio sigue igual', async () => {
      const s = await space();
      const other = await space();
      const before = await state(other.workspaceId);
      await clear(s);
      const after = await state(s.workspaceId);
      expect(after.windows).toEqual([]);
      expect(after.settings.map((x) => x.portalBookingEnabled)).toEqual([false]);
      expect((await clearedAudit(s.workspaceId)).portalBookingReset).toBe(true);
      expect(await state(other.workspaceId)).toEqual(before);
    });

    it.each([
      ['una franja', { windows: [{ weekday: 1, startMinute: 540, endMinute: 780 }] }],
      ['la duración de la sesión', { sessionMinutes: 60 }],
      ['todas las franjas borradas', { windows: [] }],
    ])('si la titular ha cambiado %s, se respeta', async (_label, change) => {
      const s = await space();
      await new AvailabilityService(prisma as any).update(s.actor, s.ownerId, dtoWith(change));
      const before = await state(s.workspaceId);
      await clear(s);
      expect(await state(s.workspaceId)).toEqual(before);
      expect((await clearedAudit(s.workspaceId)).portalBookingReset).toBe(false);
    });

    it('espacio anterior con la opción encendida a mano: no se toca aunque el horario coincida', async () => {
      const s = await space({ withSampleData: false });
      const availability = new AvailabilityService(prisma as any);
      await availability.update(s.actor, s.ownerId, dtoWith());
      await availability.setPortalBooking(s.actor, s.ownerId, { enabled: true });
      const before = await state(s.workspaceId);
      await clear(s);
      expect(await state(s.workspaceId)).toEqual(before);
    });

    it('un segundo borrado no toca el horario que la titular haya puesto después', async () => {
      const s = await space();
      await clear(s);
      await new AvailabilityService(prisma as any).update(s.actor, s.ownerId, dtoWith());
      const before = await state(s.workspaceId);
      await clear(s);
      expect(await state(s.workspaceId)).toEqual(before);
    });

    it('borrar a la vez que se cambia el horario: el cambio de la titular nunca se pierde', async () => {
      for (let i = 0; i < 6; i += 1) {
        const s = await space();
        const own = [{ weekday: 3, startMinute: 540, endMinute: 780 }];
        const results = await Promise.allSettled([clear(s), new AvailabilityService(prisma as any).update(s.actor, s.ownerId, dtoWith({ windows: own }))]);
        expect(results.map((r) => r.status)).toEqual(['fulfilled', 'fulfilled']);
        expect((await state(s.workspaceId)).windows).toEqual(own);
      }
    });
  });
});
