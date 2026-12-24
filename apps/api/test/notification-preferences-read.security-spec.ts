import { ValidationPipe } from '@nestjs/common';
import { UpdateNotificationPreferencesDto } from '../src/notifications/dto/notification.dto';
import { NotificationsService } from '../src/notifications/notifications.service';

/**
 * La lectura de preferencias de avisos (equipo y portal) devuelve solo los campos que se pueden
 * guardar: lo leído se puede volver a enviar tal cual. Datos 100 % ficticios, sin base de datos.
 */
const FIELDS = ['appointmentReminders', 'consentReminders', 'emailEnabled', 'invoiceReminders', 'reminderHoursBefore', 'smsEnabled', 'taskReminders'];
const ROW = {
  id: 'pref-1', workspaceId: 'ws-1', patientId: null, userId: 'u-1',
  appointmentReminders: false, taskReminders: true, consentReminders: false, invoiceReminders: true, emailEnabled: true, smsEnabled: false, reminderHoursBefore: 48,
  emailAppointmentRequests: null, emailPatientCancellations: true, emailTaskSubmitted: null,
  createdAt: new Date('2026-01-01'), updatedAt: new Date('2026-01-02'),
};

/** Como Prisma: si hay `select`, solo salen esos campos. */
const service = (row: Record<string, unknown> | null) => new NotificationsService({
  patientPortalAccount: { findFirst: jest.fn(async () => ({ id: 'cuenta-1' })) },
  notificationPreference: {
    findUnique: jest.fn(async ({ select }: any) => (row && select ? Object.fromEntries(Object.entries(row).filter(([key]) => select[key])) : row)),
  },
} as any);

describe.each([
  ['equipo', (s: NotificationsService) => s.getProfessionalPreferences({ sub: 'u-1', workspaceId: 'ws-1' })],
  ['portal', (s: NotificationsService) => s.getPatientPreferences({ portalAccountId: 'cuenta-1', patientId: 'p-1', workspaceId: 'ws-1' })],
])('Lectura de preferencias de avisos: %s', (_name, read) => {
  it.each([['con fila guardada', ROW], ['sin fila (valores por defecto)', null]])('%s: solo los siete campos, y se pueden volver a guardar', async (_case, row) => {
    const preferences: any = await read(service(row));
    expect(Object.keys(preferences).sort()).toEqual(FIELDS);
    if (row) expect(row).toMatchObject(preferences);
    const pipe = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true });
    await expect(pipe.transform({ ...preferences }, { type: 'body', metatype: UpdateNotificationPreferencesDto })).resolves.toMatchObject(preferences);
  });
});
