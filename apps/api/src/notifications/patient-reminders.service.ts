import { ConflictException, ForbiddenException, HttpException, HttpStatus, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import { AuthUser } from '../common/decorators/current-user.decorator';
import { assertStaffRole } from '../common/auth/assert-staff-role';
import { ClinicalAccessService } from '../clinical-access/clinical-access.service';
import { DEFAULT_TIME_ZONE, isValidTimeZone } from '../scheduling/time-zone.util';
import { UpdatePatientRemindersDto } from './dto/patient-reminders.dto';
import { NotificationMailer } from './email/notification-mailer';
import { patientSenderName } from './email/patient-email-layout';
import { PATIENT_REMINDER_HOURS_BEFORE, reminderTiming, renderPatientReminderPreview } from './email/patient-reminder-email';
import { isDeliverableStaffUser } from './email/recipient-deliverability';

/** Pruebas por usuario y espacio en 24 h (ventana móvil). */
export const TEST_EMAIL_DAILY_LIMIT = 3;
export const PATIENT_REMINDERS_PENDING_APPROVAL = 'PATIENT_REMINDERS_PENDING_APPROVAL';
export const TEST_EMAIL_UNAVAILABLE = 'TEST_EMAIL_UNAVAILABLE';
export const TEST_EMAIL_DAILY_LIMIT_CODE = 'TEST_EMAIL_DAILY_LIMIT';

const SETTINGS_ROLES = ['OWNER', 'ADMIN'] as const;

/**
 * Modo prueba de M1 (Argos, 21/12): solo con DEMO_ENVIRONMENT = "true" EXACTO, como la carga de
 * datos de ejemplo (sample-data-eligibility.ts) y el informe de activación. Sin la variable o con
 * cualquier otro valor la función está apagada: PATCH enabled=true y test-email → 409.
 */
export function patientRemindersTrialMode(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.DEMO_ENVIRONMENT === 'true';
}

// Formas de respuesta: espejo de packages/contracts/src/patient-reminders.ts (la API no importa contracts).
type Availability = 'PREVIEW_ONLY' | 'PENDING_APPROVAL';
type PreviewStatus = 'WOULD_SEND' | 'WORKSPACE_OFF' | 'NO_PATIENT_CONSENT' | 'NO_EMAIL' | 'TOO_LATE' | 'NOT_SCHEDULED' | 'PENDING_APPROVAL';
export interface SessionReminderPreview { sessionId: string; availability: Availability; status: PreviewStatus; wouldSendAt: string | null; sends: false }
export interface PatientReminderTestEmailResult { status: 'SENT' | 'FAILED'; remainingToday: number; recipientMasked: string }
export interface PatientRemindersSettings {
  availability: Availability;
  enabled: boolean;
  senderName: string | null;
  effectiveSenderName: string;
  hoursBefore: number;
  rule: 'OPT_IN_ONLY';
  preview: { senderName: string; subject: string; previewLine: string; text: string };
  testEmail: { available: boolean; dailyLimit: number; remainingToday: number; recipientMasked: string | null };
}
const DAY = 24 * 60 * 60_000;

/** «l***@dominio.es»: nunca se devuelve ni se registra el correo completo. */
export function maskEmail(email: string | null | undefined): string | null {
  const at = (email ?? '').lastIndexOf('@');
  if (at < 1) return null;
  return `${email![0]}***${email!.slice(at)}`;
}

/**
 * M1 · Recordatorios de cita por email a pacientes, visibles en el espacio de prueba.
 *
 * REGLA DE ORO: este servicio NUNCA envía nada a un paciente. Solo:
 *  - lee y guarda el interruptor y el nombre del remitente del espacio (OWNER/ADMIN);
 *  - compone la vista previa con datos INVENTADOS;
 *  - manda «una prueba» al correo de la cuenta de quien la pide (User.email leído de la BD, nunca
 *    del cuerpo de la petición), con límite diario y auditoría;
 *  - calcula, por cita, cuándo saldría el recordatorio (sin enviarlo).
 * «Espacio de prueba» = entorno demo con DEMO_ENVIRONMENT = "true" EXACTO (patientRemindersTrialMode;
 * solo datos inventados). Sin la variable o con cualquier otro valor, la función está apagada.
 * Fuera de él la función sigue apagada hasta el visto bueno legal y de Argos (decisión del 07/11).
 */
@Injectable()
export class PatientRemindersService {
  private readonly logger = new Logger('PatientReminders');

  constructor(
    private readonly prisma: PrismaService,
    private readonly mailer: NotificationMailer,
    private readonly access: ClinicalAccessService,
  ) {}

  private db(): any {
    return this.prisma as any;
  }

  /** Separado para poder probar los dos entornos. */
  protected isTrialEnvironment(): boolean {
    return patientRemindersTrialMode(process.env);
  }

  async getSettings(actor: AuthUser): Promise<PatientRemindersSettings> {
    await this.assertSettingsAccess(actor, 'patient-reminders-settings');
    return this.settingsView(actor, new Date());
  }

  /** Interruptor y remitente del espacio. AuditLog en la misma transacción (antes/después). */
  async updateSettings(actor: AuthUser, dto: UpdatePatientRemindersDto): Promise<PatientRemindersSettings> {
    await this.assertSettingsAccess(actor, 'patient-reminders-settings');
    if (dto.enabled === true && !this.isTrialEnvironment()) {
      throw new ConflictException({
        statusCode: 409,
        code: PATIENT_REMINDERS_PENDING_APPROVAL,
        message: 'Los recordatorios a pacientes siguen apagados hasta tener el visto bueno legal.',
      });
    }
    const data: Record<string, unknown> = {};
    if (typeof dto.enabled === 'boolean') data.patientRemindersEnabled = dto.enabled;
    if (dto.senderName !== undefined) data.patientRemindersSenderName = normalizeSenderName(dto.senderName);
    if (Object.keys(data).length) {
      await this.prisma.$transaction(async (tx: any) => {
        const before = await tx.workspace.findFirst({ where: { id: actor.workspaceId }, select: { patientRemindersEnabled: true, patientRemindersSenderName: true } });
        if (!before) throw new NotFoundException('Espacio no encontrado');
        await tx.workspace.updateMany({ where: { id: actor.workspaceId }, data });
        await tx.auditLog.create({
          data: {
            workspaceId: actor.workspaceId,
            actorId: actor.sub,
            action: 'PATIENT_REMINDERS_SETTINGS_UPDATED',
            entityType: 'Workspace',
            entityId: actor.workspaceId,
            metadata: {
              fields: Object.keys(data),
              before: pick(before, Object.keys(data)),
              after: pick(data, Object.keys(data)),
            },
          },
        });
      });
    }
    return this.settingsView(actor, new Date());
  }

  /**
   * «Enviarme una prueba». Destinatario: SIEMPRE el correo de la cuenta de quien la pide, leído de
   * la BD. Límite de TEST_EMAIL_DAILY_LIMIT en 24 h por usuario y espacio, reservado bajo bloqueo
   * en una transacción con su AuditLog (dos clics a la vez no se saltan el límite). El resultado
   * del envío se audita aparte, solo con un código (nunca la dirección, el asunto ni el cuerpo).
   */
  async sendTestEmail(actor: AuthUser): Promise<PatientReminderTestEmailResult> {
    await this.assertSettingsAccess(actor, 'patient-reminders-test-email');
    if (!this.isTrialEnvironment()) {
      throw new ConflictException({ statusCode: 409, code: PATIENT_REMINDERS_PENDING_APPROVAL, message: 'Los recordatorios a pacientes siguen apagados hasta tener el visto bueno legal.' });
    }
    const workspaceId = actor.workspaceId;
    const recipient = await this.ownRecipient(actor);
    if (!recipient || !this.mailer.canSendStaffPreview(workspaceId)) {
      throw new ConflictException({ statusCode: 409, code: TEST_EMAIL_UNAVAILABLE, message: 'Ahora no se puede enviar la prueba a tu correo.' });
    }
    const workspace = await this.db().workspace.findFirst({ where: { id: workspaceId }, select: { timeZone: true, patientRemindersSenderName: true } });
    const now = new Date();

    const remainingToday = await this.prisma.$transaction(async (tx: any) => {
      await tx.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', `asepsico:reminder-test-email:${workspaceId}:${actor.sub}`);
      const used = await tx.auditLog.count({
        where: { workspaceId, actorId: actor.sub, action: 'PATIENT_REMINDER_TEST_EMAIL_REQUESTED', createdAt: { gte: new Date(now.getTime() - DAY) } },
      });
      if (used >= TEST_EMAIL_DAILY_LIMIT) {
        throw new HttpException({ statusCode: 429, code: TEST_EMAIL_DAILY_LIMIT_CODE, message: 'Ya te has enviado las pruebas de hoy. Vuelve a probar mañana.' }, HttpStatus.TOO_MANY_REQUESTS);
      }
      await tx.auditLog.create({
        data: { workspaceId, actorId: actor.sub, action: 'PATIENT_REMINDER_TEST_EMAIL_REQUESTED', entityType: 'User', entityId: actor.sub, metadata: { template: 'PATIENT_APPOINTMENT_REMINDER' } },
      });
      return TEST_EMAIL_DAILY_LIMIT - used - 1;
    });

    const email = renderPatientReminderPreview(now, workspace?.timeZone ?? DEFAULT_TIME_ZONE);
    let status: 'SENT' | 'FAILED' = 'SENT';
    let code: string | null = null;
    try {
      await this.mailer.sendPatientPreviewToStaff(workspaceId, recipient, email, workspace?.patientRemindersSenderName ?? null);
    } catch (error) {
      status = 'FAILED';
      code = (error as Error)?.message === 'INVALID_RECIPIENT' ? 'INVALID_RECIPIENT' : 'PROVIDER_ERROR';
      this.logger.warn(`Prueba de recordatorio no enviada: ${code}`);
    }
    await this.db().auditLog.create({
      data: {
        workspaceId, actorId: actor.sub, action: status === 'SENT' ? 'PATIENT_REMINDER_TEST_EMAIL_SENT' : 'PATIENT_REMINDER_TEST_EMAIL_FAILED',
        entityType: 'User', entityId: actor.sub, metadata: { template: 'PATIENT_APPOINTMENT_REMINDER', ...(code ? { code } : {}) },
      },
    });
    return { status, remainingToday, recipientMasked: maskEmail(recipient)! };
  }

  /**
   * Estado del recordatorio de una cita. Solo metadatos (nunca el email ni contenido clínico):
   * OWNER/ADMIN/ASSISTANT, cualquier cita del espacio; THERAPIST, solo las suyas (403 auditado).
   */
  async sessionPreview(actor: AuthUser, sessionId: string): Promise<SessionReminderPreview> {
    assertStaffRole(actor);
    const workspaceId = actor.workspaceId;
    const session = await this.db().session.findFirst({
      where: { id: sessionId, workspaceId },
      select: { id: true, patientId: true, therapistId: true, startsAt: true, status: true },
    });
    if (!session) throw new NotFoundException('Cita no encontrada');
    // Rol según la BD (miembro activo), no solo el token: un THERAPIST con token de otro rol sigue
    // viendo solo sus citas; sin membresía activa, 403.
    const member = await this.db().workspaceMember.findFirst({ where: { workspaceId, userId: actor.sub, status: 'ACTIVE' }, select: { role: true } });
    if (!member) {
      await this.access.auditDenied(workspaceId, actor, 'session-reminder-preview', 'NOT_MEMBER', session.patientId);
      throw new ForbiddenException('No autorizado');
    }
    if ((member.role === 'THERAPIST' || actor.role === 'THERAPIST') && session.therapistId !== actor.sub) {
      await this.access.auditDenied(workspaceId, actor, 'session-reminder-preview', 'NOT_AUTHOR', session.patientId);
      throw new ForbiddenException('No puedes ver el recordatorio de la cita de otro profesional');
    }
    const view = (availability: Availability, status: PreviewStatus, at: Date | null = null): SessionReminderPreview =>
      ({ sessionId: session.id, availability, status, wouldSendAt: at ? at.toISOString() : null, sends: false });

    if (!this.isTrialEnvironment()) return view('PENDING_APPROVAL', 'PENDING_APPROVAL');
    const now = new Date();
    if (session.status !== 'SCHEDULED' || new Date(session.startsAt).getTime() <= now.getTime()) return view('PREVIEW_ONLY', 'NOT_SCHEDULED');

    const workspace = await this.db().workspace.findFirst({ where: { id: workspaceId }, select: { timeZone: true, patientRemindersEnabled: true } });
    if (!workspace?.patientRemindersEnabled) return view('PREVIEW_ONLY', 'WORKSPACE_OFF');

    const [patient, pref] = await Promise.all([
      this.db().patient.findFirst({ where: { id: session.patientId, workspaceId }, select: { email: true, portalAccessMode: true } }),
      this.db().notificationPreference.findFirst({ where: { workspaceId, patientId: session.patientId }, select: { emailEnabled: true, appointmentReminders: true } }),
    ]);
    // «Sí» del paciente: la preferencia de email que ya existe (portal). Sin fila = sin preguntar = no.
    if (!pref || pref.emailEnabled !== true || pref.appointmentReminders === false) return view('PREVIEW_ONLY', 'NO_PATIENT_CONSENT');
    if (!(await this.hasRecipient(workspaceId, session.patientId, patient))) return view('PREVIEW_ONLY', 'NO_EMAIL');

    const timing = reminderTiming(new Date(session.startsAt), now, isValidTimeZone(workspace.timeZone) ? workspace.timeZone : DEFAULT_TIME_ZONE);
    return timing.kind === 'AT' ? view('PREVIEW_ONLY', 'WOULD_SEND', timing.at) : view('PREVIEW_ONLY', 'TOO_LATE');
  }

  // ---------------------------------------------------------------------------------------

  /** OWNER/ADMIN según el token Y según la BD (miembro activo). Denegación auditada. */
  private async assertSettingsAccess(actor: AuthUser, resource: string) {
    assertStaffRole(actor);
    const allowed = (SETTINGS_ROLES as readonly string[]).includes(actor.role)
      && Boolean(await this.db().workspaceMember.findFirst({ where: { workspaceId: actor.workspaceId, userId: actor.sub, status: 'ACTIVE', role: { in: [...SETTINGS_ROLES] } }, select: { id: true } }));
    if (!allowed) {
      await this.audit403(actor, resource);
      throw new ForbiddenException('Solo la titular o administración pueden configurar los recordatorios');
    }
  }

  private async audit403(actor: AuthUser, resource: string) {
    try {
      await this.db().auditLog.create({
        data: { workspaceId: actor.workspaceId, actorId: actor?.sub ?? null, action: 'PATIENT_REMINDERS_ACCESS_DENIED', entityType: 'Workspace', entityId: actor.workspaceId, metadata: { resource, role: actor?.role ?? null } },
      });
    } catch {
      this.logger.warn(`No se pudo auditar una denegación (${resource})`);
    }
  }

  /** Correo de la cuenta de quien pide la prueba, solo si es miembro activo y se le puede enviar. */
  private async ownRecipient(actor: AuthUser): Promise<string | null> {
    const member = await this.db().workspaceMember.findFirst({
      where: { workspaceId: actor.workspaceId, userId: actor.sub, status: 'ACTIVE' },
      select: { user: { select: { email: true, isDemo: true } } },
    });
    const user = member?.user;
    return user && isDeliverableStaffUser(user) ? String(user.email).trim() : null;
  }

  private async hasRecipient(workspaceId: string, patientId: string, patient: { email?: string | null; portalAccessMode?: string | null } | null): Promise<boolean> {
    if (!patient) return false;
    const patientEmail = Boolean((patient.email ?? '').trim());
    if (patient.portalAccessMode !== 'GUARDIAN_ONLY' && patient.portalAccessMode !== 'SHARED') return patientEmail;
    const guardian = await this.db().patientPortalAccount.findFirst({ where: { workspaceId, patientId, accessorType: 'GUARDIAN', isActive: true }, select: { id: true } });
    return patient.portalAccessMode === 'GUARDIAN_ONLY' ? Boolean(guardian) : Boolean(guardian) || patientEmail;
  }

  private async settingsView(actor: AuthUser, now: Date): Promise<PatientRemindersSettings> {
    const workspaceId = actor.workspaceId;
    const trial = this.isTrialEnvironment();
    const [workspace, recipient, used] = await Promise.all([
      this.db().workspace.findFirst({ where: { id: workspaceId }, select: { timeZone: true, patientRemindersEnabled: true, patientRemindersSenderName: true } }),
      this.ownRecipient(actor),
      this.db().auditLog.count({ where: { workspaceId, actorId: actor.sub, action: 'PATIENT_REMINDER_TEST_EMAIL_REQUESTED', createdAt: { gte: new Date(now.getTime() - DAY) } } }),
    ]);
    if (!workspace) throw new NotFoundException('Espacio no encontrado');
    const email = renderPatientReminderPreview(now, workspace.timeZone ?? DEFAULT_TIME_ZONE);
    const effectiveSenderName = patientSenderName(workspace.patientRemindersSenderName);
    return {
      availability: trial ? 'PREVIEW_ONLY' : 'PENDING_APPROVAL',
      enabled: trial && workspace.patientRemindersEnabled === true,
      senderName: workspace.patientRemindersSenderName ?? null,
      effectiveSenderName,
      hoursBefore: PATIENT_REMINDER_HOURS_BEFORE,
      rule: 'OPT_IN_ONLY',
      preview: { senderName: effectiveSenderName, subject: email.subject, previewLine: previewLineOf(email.text), text: email.text },
      testEmail: {
        available: trial && Boolean(recipient) && this.mailer.canSendStaffPreview(workspaceId),
        dailyLimit: TEST_EMAIL_DAILY_LIMIT,
        remainingToday: Math.max(0, TEST_EMAIL_DAILY_LIMIT - used),
        recipientMasked: maskEmail(recipient),
      },
    };
  }
}

/** Lo que se ve en la notificación del móvil: el saludo y la primera línea, en una sola línea. */
export function previewLineOf(text: string): string {
  return text.split('\n--\n')[0].split('\n').map((line) => line.trim()).filter(Boolean).slice(0, 2).join(' ');
}

/** '' o null → null (remitente por defecto). Una línea, sin control, máx. 60. */
function normalizeSenderName(value: string | null | undefined): string | null {
  const clean = (value ?? '').replace(/[\x00-\x1f\x7f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
  return clean || null;
}

function pick(row: Record<string, any> | null, fields: string[]) {
  return Object.fromEntries(fields.map((f) => [f, row?.[f] ?? null]));
}
