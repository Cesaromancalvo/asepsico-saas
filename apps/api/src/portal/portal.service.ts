import { BadRequestException, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcryptjs';
import { randomUUID } from 'crypto';
import { PrismaService } from '../database/prisma.service';
import { decryptField, encryptField } from '../common/crypto/field-encryption';
import { ASSESSMENT_RESULT_SELECT, decryptAssessment, decryptTask } from '../common/crypto/clinical-crypto';

/**
 * Tareas que han llegado a asignarse al paciente: ni los borradores del profesional ni los que canceló
 * sin asignar (`assignedAt` vacío).
 */
const ASSIGNED_TASKS = { status: { not: 'DRAFT' }, OR: [{ status: { not: 'CANCELLED' } }, { assignedAt: { not: null } }] };

/**
 * Tarea tal como la puede ver el paciente: descifrada y SIN clinicianNotes (notas privadas del
 * profesional). saveTaskProgress/submitTask devolvían antes la fila completa, con
 * clinicianNotes cifrado; al descifrar hay que quitarlo explícitamente.
 */
function portalTask<T extends Record<string, any>>(task: T): Omit<T, 'clinicianNotes'> {
  const { clinicianNotes: _omit, ...rest } = decryptTask(task);
  return rest;
}
import { ChangePortalPasswordDto, PortalLoginDto } from './dto/portal.dto';
import { SaveTaskProgressDto } from './dto/task-response.dto';
import { PORTAL_UPCOMING_SESSIONS_LIMIT } from '../scheduling/booking-config.util';
import { isPatientPortalOpen } from './portal-access-mode.util';
import { portalPasswordFingerprint } from './portal-password-fingerprint.util';

@Injectable()
export class PortalService {
  constructor(private readonly prisma: PrismaService, private readonly jwt: JwtService) {}

  async login(dto: PortalLoginDto) {
    const email = dto.email.toLowerCase().trim();
    const account = await (this.prisma as any).patientPortalAccount.findFirst({ where:{ email, isActive:true }, include:{ patient:{ select:{ id:true, firstName:true, lastName:true, status:true } } } });
    if (!account) throw new UnauthorizedException('Credenciales incorrectas');
    // Paciente bloqueado (art. 32 LOPDGDD) o archivado: sin acceso, con el mismo mensaje genérico
    // que unas credenciales incorrectas (no se revela el estado del paciente). El PortalGuard
    // repite la comprobación (y la de deletedAt) en cada petición.
    if (!account.patient || !isPatientPortalOpen(account.patient.status)) {
      throw new UnauthorizedException('Credenciales incorrectas');
    }
    if (account.lockedUntil && account.lockedUntil > new Date()) throw new UnauthorizedException('Cuenta temporalmente bloqueada');
    const valid = await bcrypt.compare(dto.password, account.passwordHash);
    // Escrituras acotadas al workspace de la propia cuenta (nunca solo por id).
    const accountScope = { id: account.id, workspaceId: account.workspaceId, patientId: account.patientId };
    if (!valid) {
      const attempts = account.failedLoginAttempts + 1;
      await (this.prisma as any).patientPortalAccount.updateMany({ where:accountScope, data:{ failedLoginAttempts: attempts, lockedUntil: attempts >= 5 ? new Date(Date.now()+15*60_000) : null } });
      throw new UnauthorizedException('Credenciales incorrectas');
    }
    await (this.prisma as any).patientPortalAccount.updateMany({ where:accountScope, data:{ failedLoginAttempts:0, lockedUntil:null, lastLoginAt:new Date() } });
    const accessToken = await this.signAccessToken(account, account.passwordHash);
    // Con la contraseña temporal, que también conoce quien la creó, no se devuelve ningún dato del paciente.
    if (account.mustChangePassword) return { accessToken, mustChangePassword:true };
    const { id, firstName, lastName } = account.patient;
    return { accessToken, patient:{ id, firstName, lastName }, mustChangePassword:false };
  }

  async dashboard(portal: any) {
    const account = await (this.prisma as any).patientPortalAccount.findFirst({ where:{ id:portal.portalAccountId, patientId:portal.patientId, workspaceId:portal.workspaceId, isActive:true } });
    if (!account) throw new UnauthorizedException();
    // Con la contraseña temporal no se lee ni se entrega nada del paciente: la web solo pide cambiarla.
    if (account.mustChangePassword) return { mustChangePassword: true as const };
    const [patient, sessions, tasks, consents, invoices, resources] = await Promise.all([
      this.prisma.patient.findFirst({ where:{ id:portal.patientId, workspaceId:portal.workspaceId, deletedAt:null }, select:{ id:true, firstName:true, lastName:true, email:true, phone:true } }),
      // «Próximas citas»: solo las programadas. Una cita cancelada, no presentada o ya realizada no es próxima.
      this.prisma.session.findMany({ where:{ patientId:portal.patientId, workspaceId:portal.workspaceId, status:'SCHEDULED', startsAt:{ gte:new Date(Date.now()-24*60*60_000) } }, orderBy:{ startsAt:'asc' }, take:PORTAL_UPCOMING_SESSIONS_LIMIT, select:{ id:true, startsAt:true, endsAt:true, status:true, type:true, location:true, videoCallUrl:true } }),
      (this.prisma as any).therapeuticTask.findMany({ where:{ patientId:portal.patientId, patient:{ workspaceId:portal.workspaceId }, status:{ in:['PENDING','IN_PROGRESS','CHANGES_REQUESTED','SUBMITTED','COMPLETED'] } }, orderBy:[{ dueDate:'asc' },{ createdAt:'desc' }], select:{ id:true,title:true,instructions:true,status:true,dueDate:true,patientFeedback:true,reviewComment:true,submittedAt:true,completedAt:true,updatedAt:true } }),
      (this.prisma as any).consentRecord.findMany({ where:{ patientId:portal.patientId, workspaceId:portal.workspaceId }, orderBy:{ createdAt:'desc' }, select:{ id:true, title:true, type:true, status:true, signedAt:true, expiresAt:true } }),
      (this.prisma as any).invoice.findMany({ where:{ patientId:portal.patientId, workspaceId:portal.workspaceId, status:{ not:'DRAFT' } }, orderBy:{ createdAt:'desc' }, take:12, select:{ id:true, invoiceNumber:true, status:true, currency:true, issueDate:true, dueDate:true, totalCents:true, paidCents:true } }),
      (this.prisma as any).resourceShare.findMany({ where:{ patientId:portal.patientId, workspaceId:portal.workspaceId, revokedAt:null, resource:{ archivedAt:null } }, orderBy:{ sharedAt:'desc' }, select:{ id:true, sharedAt:true, resource:{ select:{ id:true,title:true,description:true,type:true,category:true,url:true,fileName:true,mimeType:true } } } }),
    ]);
    if (!patient) throw new NotFoundException();
    const decryptedTasks = tasks.map(portalTask);
    return { patient, sessions, tasks: decryptedTasks, consents, invoices, resources, mustChangePassword: Boolean(account.mustChangePassword), accessorType: account.accessorType };
  }

  /**
   * Exportación de datos propios del paciente (art. 15 RGPD, derecho de acceso): a diferencia
   * de la baja/borrado, esto SÍ se autoserve sin pasar por el profesional — no es una acción
   * destructiva, es solo entregarle al paciente (o a su tutor) una copia de lo que ya puede
   * ver en su propio portal, en un formato descargable.
   */
  async exportData(portal: any) {
    const account = await (this.prisma as any).patientPortalAccount.findFirst({ where:{ id:portal.portalAccountId, patientId:portal.patientId, workspaceId:portal.workspaceId, isActive:true } });
    if (!account) throw new UnauthorizedException();

    const [patient, sessions, tasks, assessments, consents, invoices] = await Promise.all([
      this.prisma.patient.findFirst({ where:{ id:portal.patientId, workspaceId:portal.workspaceId, deletedAt:null }, select:{ id:true, firstName:true, lastName:true, email:true, phone:true, birthDate:true, createdAt:true } }),
      this.prisma.session.findMany({ where:{ patientId:portal.patientId, workspaceId:portal.workspaceId }, orderBy:{ startsAt:'asc' }, select:{ startsAt:true, endsAt:true, status:true, type:true } }),
      (this.prisma as any).therapeuticTask.findMany({ where:{ patientId:portal.patientId, patient:{ workspaceId:portal.workspaceId }, ...ASSIGNED_TASKS }, orderBy:{ createdAt:'asc' }, select:{ title:true, instructions:true, status:true, dueDate:true, patientFeedback:true, submittedAt:true, completedAt:true } }),
      (this.prisma as any).clinicalAssessment.findMany({ where:{ patientId:portal.patientId, patient:{ workspaceId:portal.workspaceId } }, orderBy:{ administeredAt:'asc' }, select:{ scaleName:true, administeredAt:true, ...ASSESSMENT_RESULT_SELECT } }),
      (this.prisma as any).consentRecord.findMany({ where:{ patientId:portal.patientId, workspaceId:portal.workspaceId }, orderBy:{ createdAt:'asc' }, select:{ title:true, type:true, status:true, signedAt:true } }),
      (this.prisma as any).invoice.findMany({ where:{ patientId:portal.patientId, workspaceId:portal.workspaceId, status:{ not:'DRAFT' } }, orderBy:{ createdAt:'asc' }, select:{ invoiceNumber:true, status:true, totalCents:true, paidCents:true, issueDate:true } }),
    ]);
    if (!patient) throw new NotFoundException();

    const decryptedTasks = tasks.map(portalTask);

    await this.prisma.auditLog.create({ data:{ workspaceId:portal.workspaceId, actorId:null, action:'PORTAL_DATA_EXPORTED', entityType:'Patient', entityId:portal.patientId, metadata:{ accessorType:portal.accessorType } } });

    return {
      exportedAt: new Date().toISOString(),
      patient,
      sessions,
      tasks: decryptedTasks,
      // Misma información que antes (escala, puntuación, gravedad, fecha): la alerta de riesgo
      // interna (riskFlag) no se entrega al paciente.
      assessments: assessments.map((raw: any) => { const { scaleName, administeredAt, totalScore, severity } = decryptAssessment(raw); return { scaleName, totalScore, severity, administeredAt }; }),
      consents,
      invoices,
    };
  }

  /**
   * Solicitud de baja/borrado: a diferencia de exportData(), esto NUNCA ejecuta nada por sí
   * mismo — solo avisa al profesional (cláusula 9.1 del contrato art. 28: el Encargado
   * traslada la solicitud, no decide sobre el fondo). El profesional revisa y, si procede,
   * actúa manualmente con la acción de bloqueo ya existente.
   */
  async requestDeletion(portal: any, reason?: string) {
    // El motivo es texto libre del paciente y puede contener datos de salud: NO se persiste en
    // claro (ni en la auditoría ni en la notificación). Solo se registra si se indicó.
    const hasReason = Boolean(reason?.trim());
    const requestId = randomUUID();
    // Auditoría y avisos en la misma transacción: o quedan todos o ninguno.
    await this.prisma.$transaction(async (tx: any) => {
      await tx.auditLog.create({ data:{ workspaceId:portal.workspaceId, actorId:null, action:'PORTAL_DELETION_REQUESTED', entityType:'Patient', entityId:portal.patientId, metadata:{ accessorType:portal.accessorType, hasReason } } });

      // Destinatarios: OWNER/ADMIN del workspace + terapeutas con proceso ACTIVO del paciente.
      // listProfessional filtra por userId, así que cada aviso va dirigido a un usuario concreto.
      const [managers, processes] = await Promise.all([
        tx.workspaceMember.findMany({ where:{ workspaceId:portal.workspaceId, role:{ in:['OWNER','ADMIN'] }, status:'ACTIVE' }, select:{ userId:true } }),
        tx.clinicalProcess.findMany({ where:{ workspaceId:portal.workspaceId, patientId:portal.patientId, status:'ACTIVE' }, select:{ therapistId:true } }),
      ]);
      const recipients = [...new Set<string>([
        ...managers.map((m: any) => m.userId),
        ...processes.map((p: any) => p.therapistId),
      ].filter(Boolean))];
      const now = new Date();
      for (const userId of recipients) {
        await tx.notification.create({ data: {
          workspaceId: portal.workspaceId,
          audience: 'PROFESSIONAL',
          userId,
          patientId: portal.patientId,
          type: 'SYSTEM',
          title: 'Solicitud de baja de datos',
          body: 'El paciente (o su tutor) ha solicitado la baja/borrado de sus datos. Revisa la solicitud en la ficha del paciente.',
          actionUrl: `/patients/${portal.patientId}`,
          status: 'SENT',
          scheduledAt: now,
          sentAt: now,
          dedupeKey: `deletion-request:${requestId}:${userId}`,
        }});
      }
    });

    return { ok: true };
  }

  /** Alcance de una tarea del paciente autenticado: su patientId y el workspace del token. */
  private portalTaskScope(portal: any, taskId: string) {
    return { id: taskId, patientId: portal.patientId, patient: { workspaceId: portal.workspaceId } };
  }

  async saveTaskProgress(portal:any, taskId:string, dto:SaveTaskProgressDto) {
    const scope = this.portalTaskScope(portal, taskId);
    const editable = ['PENDING','IN_PROGRESS','CHANGES_REQUESTED'];
    const task:any=await (this.prisma as any).therapeuticTask.findFirst({where:{...scope,status:{in:editable}}});
    if(!task)throw new NotFoundException('Tarea no disponible');
    const now=new Date();
    const updated:any = await this.prisma.$transaction(async (tx: any) => {
      // El estado se vuelve a exigir en la escritura (compare-and-set) junto con el alcance.
      const { count } = await tx.therapeuticTask.updateMany({where:{...scope,status:{in:editable}},data:{patientFeedback:encryptField(dto.patientFeedback.trim()),status:'IN_PROGRESS',startedAt:task.startedAt||now}});
      if(!count)throw new NotFoundException('Tarea no disponible');
      await tx.auditLog.create({data:{workspaceId:portal.workspaceId,actorId:null,action:'PORTAL_TASK_PROGRESS_SAVED',entityType:'TherapeuticTask',entityId:taskId,metadata:{patientId:portal.patientId,accessorType:portal.accessorType}}});
      return tx.therapeuticTask.findFirst({where:scope});
    });
    return portalTask(updated);
  }

  async submitTask(portal:any, taskId:string) {
    const scope = this.portalTaskScope(portal, taskId);
    const submittable = ['IN_PROGRESS','CHANGES_REQUESTED'];
    const task:any=await (this.prisma as any).therapeuticTask.findFirst({where:{...scope,status:{in:submittable}}});
    if(!task)throw new BadRequestException('La tarea no puede enviarse en su estado actual');
    if(!decryptField(task.patientFeedback)?.trim())throw new BadRequestException('Añade una respuesta antes de enviar la tarea');
    const updated:any = await this.prisma.$transaction(async (tx: any) => {
      // Se exige que la respuesta validada siga siendo la guardada (no se envía una tarea vaciada entretanto).
      const { count } = await tx.therapeuticTask.updateMany({where:{...scope,status:{in:submittable},patientFeedback:task.patientFeedback},data:{status:'SUBMITTED',submittedAt:new Date()}});
      if(!count)throw new BadRequestException('La tarea no puede enviarse en su estado actual');
      await tx.auditLog.create({data:{workspaceId:portal.workspaceId,actorId:null,action:'PORTAL_TASK_SUBMITTED',entityType:'TherapeuticTask',entityId:taskId,metadata:{patientId:portal.patientId,accessorType:portal.accessorType}}});
      return tx.therapeuticTask.findFirst({where:scope});
    });
    return portalTask(updated);
  }

  async changePassword(portal:any, dto:ChangePortalPasswordDto) {
    // Cuenta del token, acotada a su paciente y workspace (lectura y escritura).
    const scope = { id:portal.portalAccountId, patientId:portal.patientId, workspaceId:portal.workspaceId };
    const account = await (this.prisma as any).patientPortalAccount.findFirst({ where:{ ...scope, isActive:true } });
    if (!account || !(await bcrypt.compare(dto.currentPassword, account.passwordHash))) throw new BadRequestException('Contraseña actual incorrecta');
    const passwordHash = await bcrypt.hash(dto.newPassword, 12);
    await this.prisma.$transaction(async (tx: any) => {
      // Se exige el mismo hash validado: si otra petición cambió la contraseña entretanto, no se pisa.
      const { count } = await tx.patientPortalAccount.updateMany({ where:{ ...scope, isActive:true, passwordHash:account.passwordHash }, data:{ passwordHash, mustChangePassword:false } });
      if (!count) throw new BadRequestException('Contraseña actual incorrecta');
      await tx.auditLog.create({ data:{ workspaceId:portal.workspaceId, actorId:null, action:'PORTAL_PASSWORD_CHANGED', entityType:'PatientPortalAccount', entityId:account.id, metadata:{ patientId:portal.patientId } } });
    });
    // Los tokens anteriores dejan de valer (llevan la huella de la contraseña antigua): este navegador recibe otro.
    return { accessToken:await this.signAccessToken(account, passwordHash) };
  }

  /** Token de sesión del portal, ligado a la contraseña con la que se emite (lo comprueba PortalGuard). */
  private signAccessToken(account:{ id:string; patientId:string; workspaceId:string; accessorType:string }, passwordHash:string) {
    return this.jwt.signAsync({
      kind:'patient_portal',
      portalAccountId:account.id,
      patientId:account.patientId,
      workspaceId:account.workspaceId,
      accessorType:account.accessorType,
      pwf:portalPasswordFingerprint(account.id, passwordHash),
    }, { expiresIn:'30m' });
  }
}
