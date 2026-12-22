import { ForbiddenException, HttpException, NotFoundException } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { ClinicalAccessService } from '../src/clinical-access/clinical-access.service';
import { encryptField } from '../src/common/crypto/field-encryption';
import { EmailOutboxService } from '../src/notifications/email/email-outbox.service';
import { NotificationMailer } from '../src/notifications/email/notification-mailer';
import { PatientRemindersService, TEST_EMAIL_DAILY_LIMIT } from '../src/notifications/patient-reminders.service';
import { SessionPreparationService } from '../src/sessions/session-preparation.service';
import { allowTestRecipientDomain, TEST_RECIPIENT_DOMAIN } from './support/test-recipient-domain';

/**
 * M1 y M2 contra PostgreSQL REAL (condiciones de Argos, 21/12/2026):
 *  (b) con patientRemindersEnabled=true la bandeja de salida sigue CANCELANDO los
 *      PATIENT_APPOINTMENT_REMINDER: no sale nada a pacientes, aunque el paciente haya dicho «sí»;
 *  (c) dos «Enviarme una prueba» a la vez no se saltan el límite de 3 en 24 h (bloqueo real);
 *      «Preparar la sesión» con una cita de otro espacio → 404;
 *  (d) OWNER con isClinician=false ante un paciente con proceso ACTIVO de otra terapeuta → 403
 *      auditado y nada de contenido en el error.
 *
 * Como los demás *-db: solo con RACE_DATABASE_URL (BD DESECHABLE ya migrada); con
 * RACE_DATABASE_REQUIRED=1 su ausencia hace fallar la suite. Transporte SMTP FALSO. Datos 100 %
 * ficticios; cada test crea su propio espacio.
 */
const url = process.env.RACE_DATABASE_URL;
if (process.env.RACE_DATABASE_REQUIRED === '1' && !url) {
  throw new Error('RACE_DATABASE_REQUIRED=1 pero RACE_DATABASE_URL no está definida: los tests de M1/M2 con BD no pueden omitirse aquí.');
}
const describeDb = url ? describe : describe.skip;
jest.setTimeout(120_000);

const MIN = 60_000;
const DAY = 24 * 60 * MIN;
// Martes 15/01/2030 11:00 en Madrid: fuera de la franja silenciosa.
const T0 = new Date('2030-01-15T10:00:00.000Z');
const ENV = {
  MAIL_SMTP_HOST: 'smtp.example.test', MAIL_SMTP_PORT: '2465', MAIL_SMTP_USER: 'usuario-ficticio', MAIL_SMTP_PASSWORD: 'secreto-ficticio',
  MAIL_FROM: 'AsePsico <avisos@notificaciones.example.test>', STAFF_EMAIL_NOTIFICATIONS_ENABLED: 'true',
};
const MARKERS = ['MARK-DB-NOTE', 'MARK-DB-SUMMARY', 'MARK-DB-GOALS', 'MARK-DB-INTERNAL', 'MARK-DB-REASON', 'TITLE-DB'];

describeDb('M1 y M2 · PostgreSQL real', () => {
  let prisma: PrismaClient;
  const run = `pmf-m1m2-${Date.now()}`;
  let seq = 0;
  let previousDemo: string | undefined;
  allowTestRecipientDomain();

  beforeAll(() => {
    prisma = new PrismaClient({ datasourceUrl: url });
    previousDemo = process.env.DEMO_ENVIRONMENT;
    process.env.DEMO_ENVIRONMENT = 'true'; // espacio de prueba: el caso más permisivo
  });
  afterAll(async () => {
    if (previousDemo === undefined) delete process.env.DEMO_ENVIRONMENT; else process.env.DEMO_ENVIRONMENT = previousDemo;
    await prisma?.$disconnect();
  });

  async function scenario(opts: { remindersEnabled?: boolean } = {}) {
    const ws = await prisma.workspace.create({
      data: { name: `Consulta ficticia ${run}-${++seq}`, timeZone: 'Europe/Madrid', patientRemindersEnabled: opts.remindersEnabled ?? false } as any,
    });
    const users: Record<string, string> = {};
    const add = async (key: string, role: string, isClinician: boolean) => {
      const u = await prisma.user.create({
        data: { email: `${key}-${run}-${seq}-${Math.random().toString(36).slice(2, 8)}@${TEST_RECIPIENT_DOMAIN}`, passwordHash: 'hash-ficticio', firstName: key, lastName: 'Ficticio' },
      });
      await prisma.workspaceMember.create({ data: { workspaceId: ws.id, userId: u.id, role: role as any, isClinician } as any });
      users[key] = u.id;
    };
    await add('owner', 'OWNER', false);
    await add('therapist', 'THERAPIST', true);
    const patient = await prisma.patient.create({
      data: { workspaceId: ws.id, firstName: 'Paciente', lastName: 'Ficticio', email: `paciente-${run}-${seq}@${TEST_RECIPIENT_DOMAIN}` },
    });
    return { ws, users, patient };
  }

  async function clinical(workspaceId: string, patientId: string, therapistId: string) {
    const process = await prisma.clinicalProcess.create({
      data: {
        workspaceId, patientId, therapistId, status: 'ACTIVE', title: encryptField('TITLE-DB')!, consultationReason: encryptField('MARK-DB-REASON'),
        goals: encryptField('MARK-DB-GOALS'), internalNotes: encryptField('MARK-DB-INTERNAL'),
      },
    });
    await prisma.session.create({
      data: {
        workspaceId, patientId, therapistId, clinicalProcessId: process.id, status: 'COMPLETED', startsAt: new Date(Date.now() - 7 * DAY),
        endsAt: new Date(Date.now() - 7 * DAY + 50 * MIN), notes: encryptField('MARK-DB-NOTE'), internalSummary: encryptField('MARK-DB-SUMMARY'),
      },
    });
    const next = await prisma.session.create({
      data: { workspaceId, patientId, therapistId, clinicalProcessId: process.id, startsAt: new Date(Date.now() + 2 * DAY), endsAt: new Date(Date.now() + 2 * DAY + 50 * MIN) },
    });
    return { process, next };
  }

  const actor = (sub: string, role: string, workspaceId: string) => ({ sub, role, workspaceId, email: `${sub}@example.test` }) as any;

  // ----------------------------------------------------------------------------------------- (b)
  it('(b) con patientRemindersEnabled=true y «sí» del paciente, la bandeja cancela PATIENT_APPOINTMENT_REMINDER sin enviar', async () => {
    const { ws, patient } = await scenario({ remindersEnabled: true });
    expect((await prisma.workspace.findUniqueOrThrow({ where: { id: ws.id } }) as any).patientRemindersEnabled).toBe(true);
    await prisma.notificationPreference.create({ data: { workspaceId: ws.id, patientId: patient.id, emailEnabled: true, appointmentReminders: true } });
    const n = await prisma.notification.create({
      data: { workspaceId: ws.id, audience: 'PATIENT', patientId: patient.id, type: 'APPOINTMENT_REMINDER', title: 'Recordatorio', body: 'Texto genérico', scheduledAt: T0, dedupeKey: `${run}-rem-${++seq}` },
    });
    const reminder = await prisma.notificationDelivery.create({
      data: { workspaceId: ws.id, notificationId: n.id, channel: 'EMAIL', status: 'PENDING', template: 'PATIENT_APPOINTMENT_REMINDER', scheduledAt: T0, expiresAt: new Date(T0.getTime() + DAY) },
    });
    // El caso más abierto posible: grupo PATIENT encendido y el espacio en la lista blanca.
    const send = jest.fn(async () => ({ messageId: '<ref-ficticia@example.test>' }));
    const mailer = new NotificationMailer({ ...ENV, PATIENT_EMAIL_NOTIFICATIONS_ENABLED: 'true', PATIENT_EMAIL_WORKSPACE_ALLOWLIST: ws.id } as any, () => ({ send }));
    const counts = await new EmailOutboxService(prisma as any, mailer).processWorkspace(ws.id, T0);
    expect(send).not.toHaveBeenCalled();
    expect(counts.emailsSent).toBe(0);
    expect(await prisma.notificationDelivery.findUniqueOrThrow({ where: { id: reminder.id } })).toEqual(
      expect.objectContaining({ status: 'CANCELLED', errorCode: 'TEMPLATE_UNAVAILABLE', sentAt: null }),
    );
  });

  // ----------------------------------------------------------------------------------------- (c)
  it(`(c) M1 · pruebas simultáneas: nunca más de ${TEST_EMAIL_DAILY_LIMIT} en 24 h`, async () => {
    const { ws, users } = await scenario({ remindersEnabled: true });
    const send = jest.fn(async () => {
      await new Promise((r) => setTimeout(r, 20));
      return { messageId: '<ref-ficticia@example.test>' };
    });
    const service = new PatientRemindersService(prisma as any, new NotificationMailer(ENV as any, () => ({ send })), new ClinicalAccessService(prisma as any));
    const owner = actor(users.owner, 'OWNER', ws.id);

    // Dos a la vez cuando solo queda un intento: una sale y la otra 429.
    for (let i = 0; i < TEST_EMAIL_DAILY_LIMIT - 1; i++) await service.sendTestEmail(owner);
    const pair = await Promise.allSettled([service.sendTestEmail(owner), service.sendTestEmail(owner)]);
    expect(pair.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const rejected = pair.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
    expect(rejected).toHaveLength(1);
    expect(rejected[0].reason).toBeInstanceOf(HttpException);
    expect(rejected[0].reason.getStatus()).toBe(429);
    expect(send).toHaveBeenCalledTimes(TEST_EMAIL_DAILY_LIMIT);
    expect(await prisma.auditLog.count({ where: { workspaceId: ws.id, actorId: users.owner, action: 'PATIENT_REMINDER_TEST_EMAIL_REQUESTED' } })).toBe(TEST_EMAIL_DAILY_LIMIT);

    // Ráfaga desde cero (otro usuario con derecho): de 6 a la vez solo salen 3.
    const admin = await prisma.user.create({ data: { email: `admin-${run}-${++seq}@${TEST_RECIPIENT_DOMAIN}`, passwordHash: 'hash-ficticio', firstName: 'Admin', lastName: 'Ficticio' } });
    await prisma.workspaceMember.create({ data: { workspaceId: ws.id, userId: admin.id, role: 'ADMIN', isClinician: false } as any });
    send.mockClear();
    const burst = await Promise.allSettled(Array.from({ length: 6 }, () => service.sendTestEmail(actor(admin.id, 'ADMIN', ws.id))));
    expect(burst.filter((r) => r.status === 'fulfilled')).toHaveLength(TEST_EMAIL_DAILY_LIMIT);
    expect(send).toHaveBeenCalledTimes(TEST_EMAIL_DAILY_LIMIT);
    for (const call of send.mock.calls as any[]) expect(call[0].to).toBe(admin.email);
    expect(await prisma.auditLog.count({ where: { workspaceId: ws.id, actorId: admin.id, action: 'PATIENT_REMINDER_TEST_EMAIL_REQUESTED' } })).toBe(TEST_EMAIL_DAILY_LIMIT);
  });

  it('(c) M2 · una cita de otro espacio → 404, sin contenido y sin auditar apertura', async () => {
    const a = await scenario();
    const b = await scenario();
    const { next: foreign } = await clinical(b.ws.id, b.patient.id, b.users.therapist);
    await clinical(a.ws.id, a.patient.id, a.users.therapist);
    const service = new SessionPreparationService(prisma as any, new ClinicalAccessService(prisma as any));
    const error = await service.prepare(a.ws.id, actor(a.users.therapist, 'THERAPIST', a.ws.id), foreign.id).catch((e) => e);
    expect(error).toBeInstanceOf(NotFoundException);
    for (const marker of MARKERS) expect(JSON.stringify(error.getResponse())).not.toContain(marker);
    expect(await prisma.auditLog.count({ where: { action: 'SESSION_PREPARATION_VIEWED', entityId: foreign.id } })).toBe(0);
    // Control: la terapeuta del otro espacio sí la prepara.
    const own = await service.prepare(b.ws.id, actor(b.users.therapist, 'THERAPIST', b.ws.id), foreign.id);
    expect(own.lastNote?.excerpt).toBe('MARK-DB-NOTE');
  });

  // ----------------------------------------------------------------------------------------- (d)
  it('(d) M2 · OWNER con isClinician=false ante un proceso ACTIVO de otra terapeuta → 403 auditado y nada de contenido', async () => {
    const { ws, users, patient } = await scenario();
    const { next } = await clinical(ws.id, patient.id, users.therapist);
    const service = new SessionPreparationService(prisma as any, new ClinicalAccessService(prisma as any));
    const error = await service.prepare(ws.id, actor(users.owner, 'OWNER', ws.id), next.id).catch((e) => e);
    expect(error).toBeInstanceOf(ForbiddenException);
    const body = JSON.stringify(error.getResponse());
    for (const marker of [...MARKERS, 'Paciente', 'Ficticio', patient.id]) expect(body).not.toContain(marker);
    const denied = await prisma.auditLog.findMany({ where: { workspaceId: ws.id, actorId: users.owner, action: 'CLINICAL_ACCESS_DENIED' } });
    expect(denied).toHaveLength(1);
    expect(denied[0].metadata).toEqual(expect.objectContaining({ resource: 'session-preparation', reason: 'NOT_CLINICIAN' }));
    for (const marker of MARKERS) expect(JSON.stringify(denied[0])).not.toContain(marker);
    expect(await prisma.auditLog.count({ where: { workspaceId: ws.id, action: 'SESSION_PREPARATION_VIEWED' } })).toBe(0);
  });
});
