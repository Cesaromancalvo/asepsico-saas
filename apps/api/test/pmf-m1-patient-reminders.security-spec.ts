import { ConflictException, ForbiddenException, HttpException, NotFoundException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { UpdatePatientRemindersDto } from '../src/notifications/dto/patient-reminders.dto';
import { NotificationMailer } from '../src/notifications/email/notification-mailer';
import { NON_NEUTRAL_WORDS } from '../src/notifications/email/patient-email-layout';
import { reminderTiming, renderPatientReminderEmail, renderPatientReminderPreview } from '../src/notifications/email/patient-reminder-email';
import { maskEmail, PatientRemindersService, patientRemindersTrialMode, TEST_EMAIL_DAILY_LIMIT } from '../src/notifications/patient-reminders.service';
import { ClinicalAccessService } from '../src/clinical-access/clinical-access.service';
import { fakeClinicalDb } from './support/fake-clinical-db';
import { allowTestRecipientDomain, TEST_RECIPIENT_DOMAIN } from './support/test-recipient-domain';

/**
 * M1 · Recordatorios por email visibles en el espacio de prueba (PMF, 21/12/2026).
 *  - Nunca se envía nada a pacientes: ni a los inventados (aunque tengan email) ni a reales.
 *  - «Enviarme una prueba» va SOLO al correo de la cuenta de quien lo pide, con límite y auditoría.
 *  - Fuera del espacio de prueba la función sigue apagada.
 *  - OWNER/ADMIN configuran; ASSISTANT ve el estado de la cita; THERAPIST solo de sus citas.
 * Datos 100 % ficticios.
 */

const WS = 'ws-1';
const WS2 = 'ws-2';
const HOUR = 60 * 60_000;
const OWNER_EMAIL = `titular@${TEST_RECIPIENT_DOMAIN}`;
const PATIENT_EMAIL = `paciente@${TEST_RECIPIENT_DOMAIN}`;
const ENV = {
  MAIL_SMTP_HOST: 'smtp.example.test', MAIL_SMTP_PORT: '2465', MAIL_SMTP_USER: 'usuario-ficticio', MAIL_SMTP_PASSWORD: 'secreto-ficticio',
  MAIL_FROM: 'AsePsico <avisos@notificaciones.example.test>', STAFF_EMAIL_NOTIFICATIONS_ENABLED: 'true',
};

type Role = 'OWNER' | 'ADMIN' | 'THERAPIST' | 'ASSISTANT';
const actor = (sub: string, role: Role, workspaceId = WS) => ({ sub, role, workspaceId, email: `${sub}@example.test` }) as any;

class TestableService extends PatientRemindersService {
  trial = true;
  protected isTrialEnvironment() { return this.trial; }
}

function setup(opts: { env?: Record<string, string>; trial?: boolean; enabled?: boolean } = {}) {
  const member = (userId: string, role: Role, workspaceId = WS) => ({ id: `m-${userId}-${workspaceId}`, workspaceId, userId, role, isClinician: role === 'THERAPIST', status: 'ACTIVE' });
  const ses = (id: string, therapistId: string, patientId: string, startsAt: Date, extra: Record<string, unknown> = {}) =>
    ({ id, workspaceId: WS, patientId, therapistId, clinicalProcessId: null, startsAt, endsAt: new Date(startsAt.getTime() + HOUR), status: 'SCHEDULED', ...extra });
  const soon = new Date(Date.now() + 3 * 24 * HOUR);
  const prisma = fakeClinicalDb({
    workspace: [
      { id: WS, name: 'Consulta Ficticia', timeZone: 'Europe/Madrid', patientRemindersEnabled: opts.enabled ?? true, patientRemindersSenderName: null },
      { id: WS2, name: 'Otra', timeZone: 'Europe/Madrid', patientRemindersEnabled: true, patientRemindersSenderName: null },
    ],
    user: [
      { id: 'owner', email: OWNER_EMAIL, isDemo: false }, { id: 'admin', email: `admin@${TEST_RECIPIENT_DOMAIN}`, isDemo: false },
      { id: 't-a', email: `ta@${TEST_RECIPIENT_DOMAIN}`, isDemo: false }, { id: 'assistant', email: `rec@${TEST_RECIPIENT_DOMAIN}`, isDemo: false },
      { id: 'demo-owner', email: `demo@${TEST_RECIPIENT_DOMAIN}`, isDemo: true },
    ],
    workspaceMember: [member('owner', 'OWNER'), member('admin', 'ADMIN'), member('t-a', 'THERAPIST'), member('t-b', 'THERAPIST'), member('assistant', 'ASSISTANT'), member('demo-owner', 'OWNER'), member('owner-ws2', 'OWNER', WS2)],
    patient: [
      { id: 'p-yes', workspaceId: WS, firstName: 'Paciente', lastName: 'Ficticio', email: PATIENT_EMAIL, portalAccessMode: 'PATIENT_ONLY' },
      { id: 'p-no', workspaceId: WS, firstName: 'Otra', lastName: 'Ficticia', email: PATIENT_EMAIL, portalAccessMode: 'PATIENT_ONLY' },
      { id: 'p-noemail', workspaceId: WS, firstName: 'Sin', lastName: 'Correo', email: null, portalAccessMode: 'PATIENT_ONLY' },
      { id: 'p-ws2', workspaceId: WS2, firstName: 'Ajena', lastName: 'Ficticia', email: PATIENT_EMAIL, portalAccessMode: 'PATIENT_ONLY' },
    ],
    notificationPreference: [
      { id: 'np-yes', workspaceId: WS, patientId: 'p-yes', emailEnabled: true, appointmentReminders: true },
      { id: 'np-noemail', workspaceId: WS, patientId: 'p-noemail', emailEnabled: true, appointmentReminders: true },
      { id: 'np-ws2', workspaceId: WS2, patientId: 'p-ws2', emailEnabled: true, appointmentReminders: true },
    ],
    session: [
      ses('s-yes', 't-a', 'p-yes', soon), ses('s-no', 't-a', 'p-no', soon), ses('s-noemail', 't-a', 'p-noemail', soon),
      ses('s-other', 't-b', 'p-yes', soon), ses('s-past', 't-a', 'p-yes', new Date(Date.now() - HOUR), { status: 'COMPLETED' }),
      ses('s-close', 't-a', 'p-yes', new Date(Date.now() + 2 * HOUR)),
      { ...ses('s-ws2', 'owner-ws2', 'p-ws2', soon), workspaceId: WS2 },
    ],
  });
  // El doble no resuelve workspaceMember.user: se añade como lo haría Prisma con select.
  const findMember = prisma.workspaceMember.findFirst;
  prisma.workspaceMember.findFirst = jest.fn(async (args: any) => {
    const row = await findMember(args);
    if (row && args?.select?.user) row.user = prisma.__store.user.find((u: any) => u.id === row.userId) ?? null;
    return row;
  });
  const send = jest.fn(async (_message: any) => ({ messageId: 'ref-ficticia' }));
  const mailer = new NotificationMailer({ ...ENV, ...(opts.env ?? {}) } as any, () => ({ send }));
  const access = new ClinicalAccessService(prisma);
  const service = new TestableService(prisma, mailer, access);
  service.trial = opts.trial ?? true;
  const audits = (action: string) => prisma.__store.auditLog.filter((a: any) => a.action === action);
  return { prisma, service, send, audits };
}

describe('M1 · plantilla del recordatorio (vista previa con datos inventados)', () => {
  const now = new Date('2026-11-09T09:00:00Z');
  it('asunto y primera línea neutros; solo fecha y hora de la cita inventada', () => {
    const email = renderPatientReminderPreview(now, 'Europe/Madrid');
    expect(email.subject).toBe('Recordatorio de cita: martes 10 de noviembre, 10:00');
    const [greeting, first] = email.text.split('\n').filter(Boolean);
    for (const text of [email.subject, greeting, first]) expect(text).not.toMatch(NON_NEUTRAL_WORDS);
    expect(first).toContain('(hora peninsular)');
    expect(email.text).toContain('Hola, Lucía:');
    for (const text of [email.text, email.html]) expect(text).not.toMatch(/terap|psicol|sesi[oó]n|https?:\/\/[^\s]*\?/i);
  });
  it('la plantilla no admite datos de un paciente: solo fecha, hora y zona', () => {
    const email = renderPatientReminderEmail({ startsAt: new Date('2026-11-10T09:00:00Z'), timeZone: 'Europe/Madrid', firstName: 'MARCA-NOMBRE', lastName: 'MARCA-APELLIDO' } as any);
    expect(email.text).not.toContain('MARCA');
    expect(email.html).not.toContain('MARCA');
  });
});

describe('M1 · cuándo saldría (24 h antes, franja silenciosa 21:00–07:00 Madrid)', () => {
  const tz = 'Europe/Madrid';
  const now = new Date('2026-01-01T09:00:00Z');
  it.each([
    ['2026-11-10T07:30:00Z', '2026-11-09T07:30:00.000Z'], // martes 08:30 → lunes 08:30
    ['2026-11-10T05:30:00Z', '2026-11-08T19:00:00.000Z'], // martes 06:30 → domingo 20:00
    ['2026-11-10T21:00:00Z', '2026-11-09T19:00:00.000Z'], // martes 22:00 → lunes 20:00
    ['2026-03-31T04:30:00Z', '2026-03-29T18:00:00.000Z'], // martes 06:30 CEST tras el cambio → domingo 20:00 CEST
  ])('cita %s → %s', (startsAt, expected) => {
    const timing = reminderTiming(new Date(startsAt), now, tz);
    expect(timing).toEqual({ kind: 'AT', at: new Date(expected) });
  });
  it('a 5 h vista y de día: en la siguiente pasada; a 2 h vista o de noche: no sale', () => {
    const day = new Date('2026-11-10T09:00:00Z');
    expect(reminderTiming(new Date(day.getTime() + 5 * HOUR), day, tz)).toEqual({ kind: 'AT', at: day });
    expect(reminderTiming(new Date(day.getTime() + 2 * HOUR), day, tz)).toEqual({ kind: 'TOO_LATE' });
    const night = new Date('2026-11-10T22:00:00Z'); // 23:00 Madrid
    expect(reminderTiming(new Date(night.getTime() + 10 * HOUR), night, tz)).toEqual({ kind: 'TOO_LATE' });
  });
});

describe('M1 · ajustes del espacio (OWNER/ADMIN)', () => {
  allowTestRecipientDomain();

  it.each([['assistant', 'ASSISTANT'], ['t-a', 'THERAPIST']] as const)('%s no lee ni cambia los ajustes ni manda pruebas (403 auditado)', async (sub, role) => {
    const { service, audits, send } = setup();
    await expect(service.getSettings(actor(sub, role))).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service.updateSettings(actor(sub, role), { enabled: true })).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service.sendTestEmail(actor(sub, role))).rejects.toBeInstanceOf(ForbiddenException);
    expect(audits('PATIENT_REMINDERS_ACCESS_DENIED')).toHaveLength(3);
    expect(send).not.toHaveBeenCalled();
  });

  it('el rol del token no basta: un THERAPIST en la BD con token de OWNER recibe 403', async () => {
    const { service } = setup();
    await expect(service.getSettings(actor('t-a', 'OWNER'))).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('OWNER ve interruptor, vista previa, regla de solo «sí» y su correo enmascarado', async () => {
    const { service } = setup();
    const view = await service.getSettings(actor('owner', 'OWNER'));
    expect(view).toMatchObject({ availability: 'PREVIEW_ONLY', enabled: true, rule: 'OPT_IN_ONLY', hoursBefore: 24, effectiveSenderName: 'Avisos de cita' });
    expect(view.preview.subject).toMatch(/^Recordatorio de cita: /);
    expect(view.testEmail).toEqual({ available: true, dailyLimit: TEST_EMAIL_DAILY_LIMIT, remainingToday: TEST_EMAIL_DAILY_LIMIT, recipientMasked: `t***@${TEST_RECIPIENT_DOMAIN}` });
    expect(JSON.stringify(view)).not.toContain(OWNER_EMAIL);
  });

  it('cambiar interruptor y remitente queda auditado en la misma transacción; un remitente no neutro usa el de por defecto', async () => {
    const { prisma, service, audits } = setup({ enabled: false });
    const view = await service.updateSettings(actor('admin', 'ADMIN'), { enabled: true, senderName: 'Psicología Ficticia' });
    expect(prisma.$transaction).toHaveBeenCalled();
    expect(view.enabled).toBe(true);
    expect(view.senderName).toBe('Psicología Ficticia');
    expect(view.effectiveSenderName).toBe('Avisos de cita');
    const [log] = audits('PATIENT_REMINDERS_SETTINGS_UPDATED');
    expect(log.metadata).toEqual({
      fields: ['patientRemindersEnabled', 'patientRemindersSenderName'],
      before: { patientRemindersEnabled: false, patientRemindersSenderName: null },
      after: { patientRemindersEnabled: true, patientRemindersSenderName: 'Psicología Ficticia' },
    });
    expect(prisma.__store.workspace.find((w: any) => w.id === WS2).patientRemindersSenderName).toBeNull();
  });

  it('fuera del espacio de prueba no se puede encender (409) y se ve apagado', async () => {
    const { service, audits } = setup({ trial: false, enabled: false });
    await expect(service.updateSettings(actor('owner', 'OWNER'), { enabled: true })).rejects.toMatchObject({ response: { code: 'PATIENT_REMINDERS_PENDING_APPROVAL' } });
    expect(audits('PATIENT_REMINDERS_SETTINGS_UPDATED')).toHaveLength(0);
    const view = await service.getSettings(actor('owner', 'OWNER'));
    expect(view).toMatchObject({ availability: 'PENDING_APPROVAL', enabled: false });
    expect(view.testEmail.available).toBe(false);
  });

  it('DTO con lista blanca: campos desconocidos y nombres largos se rechazan', async () => {
    const errors = await validate(plainToInstance(UpdatePatientRemindersDto, { enabled: true, patientEmail: 'x@y.test' }), { whitelist: true, forbidNonWhitelisted: true });
    expect(errors.map((e) => e.property)).toContain('patientEmail');
    const long = await validate(plainToInstance(UpdatePatientRemindersDto, { senderName: 'x'.repeat(61) }), { whitelist: true, forbidNonWhitelisted: true });
    expect(long).toHaveLength(1);
    const nonBool = await validate(plainToInstance(UpdatePatientRemindersDto, { enabled: 'true' }), { whitelist: true, forbidNonWhitelisted: true });
    expect(nonBool).toHaveLength(1);
  });
});

describe('M1 · «Enviarme una prueba»: solo al correo propio, con límite diario y auditoría', () => {
  allowTestRecipientDomain();

  it('va al correo de la cuenta de quien lo pide, con remitente neutro y datos inventados', async () => {
    const { service, send, audits } = setup();
    const result = await service.sendTestEmail(actor('owner', 'OWNER'));
    expect(result).toEqual({ status: 'SENT', remainingToday: TEST_EMAIL_DAILY_LIMIT - 1, recipientMasked: `t***@${TEST_RECIPIENT_DOMAIN}` });
    expect(send).toHaveBeenCalledTimes(1);
    const message = send.mock.calls[0][0];
    expect(message.to).toBe(OWNER_EMAIL);
    expect(message.from).toBe('Avisos de cita <avisos@notificaciones.example.test>');
    expect(message.subject).toMatch(/^Recordatorio de cita: /);
    expect(`${message.text}${message.html}`).not.toContain(PATIENT_EMAIL);
    expect(audits('PATIENT_REMINDER_TEST_EMAIL_REQUESTED')).toHaveLength(1);
    expect(audits('PATIENT_REMINDER_TEST_EMAIL_SENT')).toHaveLength(1);
    for (const log of audits('PATIENT_REMINDER_TEST_EMAIL_SENT')) expect(JSON.stringify(log)).not.toContain('@');
  });

  it(`a la prueba ${TEST_EMAIL_DAILY_LIMIT + 1} en 24 h → 429 sin enviar`, async () => {
    const { service, send } = setup();
    for (let i = 0; i < TEST_EMAIL_DAILY_LIMIT; i++) await service.sendTestEmail(actor('owner', 'OWNER'));
    const error = await service.sendTestEmail(actor('owner', 'OWNER')).catch((e) => e);
    expect(error).toBeInstanceOf(HttpException);
    expect(error.getStatus()).toBe(429);
    expect(send).toHaveBeenCalledTimes(TEST_EMAIL_DAILY_LIMIT);
    // El límite es por usuario: ADMIN aún puede.
    await expect(service.sendTestEmail(actor('admin', 'ADMIN'))).resolves.toMatchObject({ status: 'SENT' });
  });

  it('la reserva del cupo va bajo bloqueo en una transacción', async () => {
    const { prisma, service } = setup();
    await service.sendTestEmail(actor('owner', 'OWNER'));
    expect(prisma.$executeRawUnsafe).toHaveBeenCalledWith(expect.stringContaining('pg_advisory_xact_lock'), `asepsico:reminder-test-email:${WS}:owner`);
  });

  it.each([
    ['correo del equipo apagado', { env: { STAFF_EMAIL_NOTIFICATIONS_ENABLED: 'false' } }, 'owner'],
    ['espacio fuera de la lista blanca del equipo', { env: { STAFF_EMAIL_NOTIFICATIONS_ENABLED: 'true', STAFF_EMAIL_WORKSPACE_ALLOWLIST: 'otro' } }, 'owner'],
    ['cuenta demo (isDemo)', {}, 'demo-owner'],
  ])('%s → 409 sin enviar ni gastar intentos', async (_name, opts, sub) => {
    const { service, send, audits } = setup(opts as any);
    await expect(service.sendTestEmail(actor(sub, 'OWNER'))).rejects.toMatchObject({ response: { code: 'TEST_EMAIL_UNAVAILABLE' } });
    expect(send).not.toHaveBeenCalled();
    expect(audits('PATIENT_REMINDER_TEST_EMAIL_REQUESTED')).toHaveLength(0);
  });

  it('fuera del espacio de prueba → 409 y no sale nada', async () => {
    const { service, send } = setup({ trial: false });
    await expect(service.sendTestEmail(actor('owner', 'OWNER'))).rejects.toBeInstanceOf(ConflictException);
    expect(send).not.toHaveBeenCalled();
  });

  it('si el proveedor falla: FAILED auditado solo con código, sin dirección', async () => {
    const { prisma, service, audits } = setup();
    const mailer = new NotificationMailer(ENV as any, () => ({ send: jest.fn(async () => { throw new Error('caída ficticia'); }) }));
    const failing = new TestableService(prisma, mailer, new ClinicalAccessService(prisma));
    await expect(failing.sendTestEmail(actor('owner', 'OWNER'))).resolves.toMatchObject({ status: 'FAILED' });
    expect(audits('PATIENT_REMINDER_TEST_EMAIL_FAILED')[0].metadata).toEqual({ template: 'PATIENT_APPOINTMENT_REMINDER', code: 'PROVIDER_ERROR' });
    void service;
  });

  it('maskEmail nunca devuelve el correo completo', () => {
    expect(maskEmail('lucia@dominio.test')).toBe('l***@dominio.test');
    expect(maskEmail(null)).toBeNull();
    expect(maskEmail('sin-arroba')).toBeNull();
  });
});

describe('M1 · vista previa por cita: «Se enviaría…» y nunca se envía', () => {
  allowTestRecipientDomain();

  it('paciente con «sí» y email → WOULD_SEND 24 h antes; nada sale', async () => {
    const { service, send } = setup();
    const view = await service.sessionPreview(actor('t-a', 'THERAPIST'), 's-yes');
    expect(view.status).toBe('WOULD_SEND');
    expect(view.sends).toBe(false);
    expect(new Date(view.wouldSendAt!).getTime()).toBeLessThan(Date.now() + 3 * 24 * HOUR);
    expect(send).not.toHaveBeenCalled();
  });

  it.each([
    ['s-no', 'NO_PATIENT_CONSENT'],
    ['s-noemail', 'NO_EMAIL'],
    ['s-past', 'NOT_SCHEDULED'],
    ['s-close', 'TOO_LATE'],
  ])('%s → %s', async (sessionId, status) => {
    const { service } = setup();
    expect((await service.sessionPreview(actor('owner', 'OWNER'), sessionId)).status).toBe(status);
  });

  it('interruptor apagado → WORKSPACE_OFF; fuera del espacio de prueba → PENDING_APPROVAL', async () => {
    expect((await setup({ enabled: false }).service.sessionPreview(actor('owner', 'OWNER'), 's-yes')).status).toBe('WORKSPACE_OFF');
    expect((await setup({ trial: false }).service.sessionPreview(actor('owner', 'OWNER'), 's-yes'))).toMatchObject({ availability: 'PENDING_APPROVAL', status: 'PENDING_APPROVAL', wouldSendAt: null });
  });

  it('ASSISTANT ve el estado; la respuesta no lleva email, nombre ni nada clínico', async () => {
    const { service } = setup();
    const view = await service.sessionPreview(actor('assistant', 'ASSISTANT'), 's-yes');
    expect(Object.keys(view).sort()).toEqual(['availability', 'sends', 'sessionId', 'status', 'wouldSendAt']);
    expect(JSON.stringify(view)).not.toMatch(/@|Paciente|Ficticio/);
  });

  it('THERAPIST no ve el de la cita de otro profesional (403 auditado)', async () => {
    const { service, audits } = setup();
    await expect(service.sessionPreview(actor('t-a', 'THERAPIST'), 's-other')).rejects.toBeInstanceOf(ForbiddenException);
    expect(audits('CLINICAL_ACCESS_DENIED')[0].metadata).toMatchObject({ resource: 'session-reminder-preview', reason: 'NOT_AUTHOR' });
  });

  it('una cita de otro espacio → 404', async () => {
    const { service } = setup();
    await expect(service.sessionPreview(actor('owner', 'OWNER'), 's-ws2')).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('M1 · modo prueba solo con DEMO_ENVIRONMENT = "true" exacto (Argos 21/12)', () => {
  allowTestRecipientDomain();

  it.each([[undefined, false], ['', false], ['1', false], ['TRUE', false], ['true ', false], ['false', false], ['true', true]])('DEMO_ENVIRONMENT=%p → %p', (value, expected) => {
    expect(patientRemindersTrialMode(value === undefined ? {} : { DEMO_ENVIRONMENT: value })).toBe(expected);
  });

  it.each([undefined, 'yes', 'TRUE'])('con DEMO_ENVIRONMENT=%p el servicio real responde 409 a PATCH y test-email', async (value) => {
    const { prisma, send } = setup();
    const service = new PatientRemindersService(prisma, new NotificationMailer(ENV as any, () => ({ send })), new ClinicalAccessService(prisma));
    const previous = process.env.DEMO_ENVIRONMENT;
    if (value === undefined) delete process.env.DEMO_ENVIRONMENT; else process.env.DEMO_ENVIRONMENT = value;
    try {
      await expect(service.updateSettings(actor('owner', 'OWNER'), { enabled: true })).rejects.toMatchObject({ response: { code: 'PATIENT_REMINDERS_PENDING_APPROVAL' } });
      await expect(service.sendTestEmail(actor('owner', 'OWNER'))).rejects.toMatchObject({ response: { code: 'PATIENT_REMINDERS_PENDING_APPROVAL' } });
      expect(send).not.toHaveBeenCalled();
    } finally {
      if (previous === undefined) delete process.env.DEMO_ENVIRONMENT; else process.env.DEMO_ENVIRONMENT = previous;
    }
  });

  it('con DEMO_ENVIRONMENT=true el servicio real sí está en modo prueba', async () => {
    const { prisma, send } = setup();
    const service = new PatientRemindersService(prisma, new NotificationMailer(ENV as any, () => ({ send })), new ClinicalAccessService(prisma));
    const previous = process.env.DEMO_ENVIRONMENT;
    process.env.DEMO_ENVIRONMENT = 'true';
    try {
      await expect(service.sendTestEmail(actor('owner', 'OWNER'))).resolves.toMatchObject({ status: 'SENT' });
    } finally {
      if (previous === undefined) delete process.env.DEMO_ENVIRONMENT; else process.env.DEMO_ENVIRONMENT = previous;
    }
  });
});

describe('M1 · vista previa por cita: rol según la BD (Argos 21/12)', () => {
  it('un THERAPIST en la BD con token de ASSISTANT no ve la cita de otro profesional', async () => {
    const { service } = setup();
    await expect(service.sessionPreview(actor('t-a', 'ASSISTANT'), 's-other')).rejects.toBeInstanceOf(ForbiddenException);
  });
  it('sin membresía activa en el espacio → 403', async () => {
    const { service } = setup();
    await expect(service.sessionPreview(actor('desconocido', 'OWNER'), 's-yes')).rejects.toBeInstanceOf(ForbiddenException);
  });
});

describe('M1 · retoques (22/12): saludo primero y sin caché', () => {
  it('el saludo va antes de «Te recordamos…» en texto, HTML y vista previa', async () => {
    const email = renderPatientReminderPreview(new Date('2026-11-09T09:00:00Z'), 'Europe/Madrid');
    const lines = email.text.split('\n--\n')[0].split('\n').filter(Boolean);
    expect(lines[0]).toBe('Hola, Lucía:');
    expect(lines[1]).toMatch(/^Te recordamos tu cita: /);
    expect(email.html.indexOf('Hola, Lucía:')).toBeLessThan(email.html.indexOf('Te recordamos'));
    const { service } = setup();
    const view = await service.getSettings(actor('owner', 'OWNER'));
    expect(view.preview.previewLine).toMatch(/^Hola, Lucía: Te recordamos tu cita: /);
    expect(view.preview.text.startsWith('Hola, Lucía:')).toBe(true);
  });

  it('GET /sessions/:id/reminder-preview responde Cache-Control: no-store', () => {
    const { HEADERS_METADATA } = require('@nestjs/common/constants');
    const { NotificationsController } = require('../src/notifications/notifications.controller');
    expect(Reflect.getMetadata(HEADERS_METADATA, NotificationsController.prototype.sessionReminderPreview)).toEqual([{ name: 'Cache-Control', value: 'no-store' }]);
  });
});
