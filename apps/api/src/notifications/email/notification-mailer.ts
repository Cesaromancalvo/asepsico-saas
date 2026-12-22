import { Injectable } from '@nestjs/common';
import { MailTransport, MIN_MAIL_PART_LENGTH, smtpTransport } from '../../mail/mail.service';
import { SmtpConfig } from '../../mail/mail.config';
import { EmailTemplateName, RenderedEmail, templateGroup } from './email-templates';
import { groupEnabledFor, NotificationEmailConfig, readNotificationEmailConfig } from './notification-email.config';
import { patientSenderName } from './patient-email-layout';

export class EmailGroupDisabledError extends Error {}

/**
 * Envío de los avisos por email. La PLANTILLA decide el tipo de destinatario (STAFF / PATIENT), y con
 * él el interruptor y el remitente (N0-5 / M7): equipo → MAIL_FROM; pacientes → nombre visible neutro
 * del espacio (M1, por defecto «Avisos de cita») + PATIENT_MAIL_FROM o, si no está, la dirección de
 * MAIL_FROM. Quien llama no puede pasar un remitente: solo el nombre visible del espacio, que se
 * neutraliza.
 *
 * Nunca registra destinatarios, asuntos ni cuerpos. Sin cabeceras propias (TEM convierte los
 * metadatos en cabeceras visibles): solo from, to, subject, text y html.
 */
@Injectable()
export class NotificationMailer {
  readonly config: NotificationEmailConfig;
  private readonly transport: MailTransport | null;

  constructor(env: NodeJS.ProcessEnv = process.env, transportFactory: (config: { smtp: SmtpConfig }) => MailTransport = smtpTransport) {
    this.config = readNotificationEmailConfig(env);
    this.transport = this.config.smtp ? transportFactory({ smtp: this.config.smtp }) : null;
  }

  /** Remitente según la plantilla. Lanza si falta la configuración. */
  senderFor(template: EmailTemplateName, workspaceSenderName?: string | null): string {
    if (templateGroup(template) === 'STAFF') {
      if (!this.config.from) throw new EmailGroupDisabledError('Remitente no configurado');
      return this.config.from;
    }
    if (!this.config.patientFromAddress) throw new EmailGroupDisabledError('Remitente de pacientes no configurado');
    return `${patientSenderName(workspaceSenderName)} <${this.config.patientFromAddress}>`;
  }

  async send(template: EmailTemplateName, to: string, email: RenderedEmail, workspaceSenderName?: string | null): Promise<{ providerRef: string | null }> {
    const group = templateGroup(template);
    if (!this.transport) throw new EmailGroupDisabledError('Sin transporte de correo');
    if (group === 'STAFF' ? !this.config.staff.enabled : !this.config.patient.enabled) throw new EmailGroupDisabledError(`Grupo ${group} apagado`);
    if (!/^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/.test(to)) throw new Error('INVALID_RECIPIENT');
    if (email.subject.length < MIN_MAIL_PART_LENGTH || email.text.length < MIN_MAIL_PART_LENGTH) throw new Error('Asunto y cuerpo deben tener al menos 10 caracteres');
    if (/[\r\n]/.test(email.subject)) throw new Error('Asunto no válido');
    const from = this.senderFor(template, workspaceSenderName);
    const result = await this.transport.send({ from, to, subject: email.subject, text: email.text, html: email.html });
    return { providerRef: (result && result.messageId) || null };
  }

  /**
   * M1 · ¿Se puede mandar ahora la prueba del recordatorio en este espacio? El destinatario es del
   * EQUIPO (la propia profesional), así que la gobierna el interruptor del equipo
   * (STAFF_EMAIL_NOTIFICATIONS_ENABLED + su lista blanca), nunca el de pacientes.
   */
  canSendStaffPreview(workspaceId: string): boolean {
    return Boolean(this.transport && this.config.patientFromAddress && groupEnabledFor(this.config, 'STAFF', workspaceId));
  }

  /**
   * M1 · «Enviarme una prueba»: la plantilla del recordatorio al PACIENTE, con datos inventados, al
   * correo de la propia profesional y con el mismo remitente que vería el paciente (nombre neutro
   * del espacio + dirección de pacientes). Quien llama solo puede pasar el correo de la cuenta del
   * usuario que lo pide (PatientRemindersService); nunca el de un paciente.
   */
  async sendPatientPreviewToStaff(workspaceId: string, to: string, email: RenderedEmail, workspaceSenderName?: string | null): Promise<{ providerRef: string | null }> {
    if (!this.canSendStaffPreview(workspaceId)) throw new EmailGroupDisabledError('Grupo STAFF apagado');
    if (!/^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/.test(to)) throw new Error('INVALID_RECIPIENT');
    if (email.subject.length < MIN_MAIL_PART_LENGTH || email.text.length < MIN_MAIL_PART_LENGTH) throw new Error('Asunto y cuerpo deben tener al menos 10 caracteres');
    if (/[\r\n]/.test(email.subject)) throw new Error('Asunto no válido');
    const from = this.senderFor('PATIENT_APPOINTMENT_REMINDER', workspaceSenderName);
    const result = await this.transport!.send({ from, to, subject: email.subject, text: email.text, html: email.html });
    return { providerRef: (result && result.messageId) || null };
  }
}
