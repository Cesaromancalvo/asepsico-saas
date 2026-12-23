import { ForbiddenException, Injectable, Logger, NotFoundException, Optional, UnauthorizedException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { compare } from 'bcryptjs';
import { AuthUser } from '../common/decorators/current-user.decorator';
import { PrismaService } from '../database/prisma.service';
import { decryptDeep, decryptPatientRecord } from '../common/crypto/clinical-crypto';
import { ClinicalAccessService, readsWholeRecord } from '../clinical-access/clinical-access.service';
import { EXPORT_ALLOWED_REASONS } from '../exceptional-access/exceptional-access.policy';
import { PRIVATE_NOTES_ARCHIVED_ACTION } from '../workspace-members/member-removal.service';
import { SESSION_PRIVATE_NOTES_ARCHIVED_ACTION } from '../workspace-members/session-private-notes.util';

const CLINICAL_ROLES = ['OWNER', 'ADMIN', 'THERAPIST'];
const ADMIN_ROLES = ['OWNER', 'ADMIN'];
/**
 * La exportación administrativa no dice qué citas ni qué procesos tienen notas del profesional: su registro
 * de actividad va sin estos eventos ni estas claves. En la BD, la auditoría sigue completa.
 */
const NOTE_ACTIONS = ['SESSION_NOTES_UPDATED', SESSION_PRIVATE_NOTES_ARCHIVED_ACTION, PRIVATE_NOTES_ARCHIVED_ACTION];
const SESSION_NOTE_METADATA_KEYS = ['notesUpdated', 'internalSummaryUpdated', 'keptSessionIdsWithPrivateNotes'];
/**
 * Listas de lo permitido en eventos de OTRAS personas: lo que no esté aquí no sale, tampoco en un evento
 * nuevo. Al añadir una clave, comprobar que no dice nada del contenido clínico.
 */
const CLINICAL_ENTITY_TYPES = ['ClinicalHistory', 'TherapyGoal', 'ClinicalReport', 'ClinicalProcess', 'TherapeuticTask', 'ConsentRecord', 'ClinicalAssessment', 'ResourceShare'];
const CLINICAL_METADATA_KEYS = [
  'patientId', 'therapistId', 'authorId', 'targetTherapistId', 'accessorType',
  'type', 'status', 'from', 'to', 'previousStatus', 'newStatus',
  'selfAssigned', 'overHistory', 'reasonCode', 'cancelledFutureSessions', 'patientPortalNotice',
  'source', 'origin', 'importJobId',
];
/** Únicas acciones cuyo `updatedFields` sale: plantillas del espacio, sin paciente. */
const UPDATED_FIELDS_ACTIONS = ['TASK_TEMPLATE_UPDATED'];

/**
 * Eventos exportables. Una edición de proceso que solo tocó las notas internas sale únicamente en la
 * exportación de quien la hizo; va en la consulta para que tampoco cuente en el límite de filas.
 */
function exportableAuditWhere(user: AuthUser): Prisma.AuditLogWhereInput {
  return {
    workspaceId: user.workspaceId,
    action: { notIn: NOTE_ACTIONS },
    OR: [
      { action: { not: 'CLINICAL_PROCESS_UPDATED' } },
      { actorId: user.sub },
      { NOT: { metadata: { path: ['updatedFields'], equals: ['internalNotes'] } } },
    ],
  };
}

function exportableMetadata<T extends { action: string; entityType: string; actorId: string | null; metadata: unknown }>(log: T, userId: string): T {
  const { metadata } = log;
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return log;
  const own = log.actorId === userId;
  const clinical = CLINICAL_ENTITY_TYPES.includes(log.entityType);
  const visible = Object.entries(metadata).filter(([key]) => {
    if (SESSION_NOTE_METADATA_KEYS.includes(key)) return false;
    if (own) return true;
    // En tareas, `from` igual a `to` delataría la nota privada: es la única edición sin cambio de estado.
    if (clinical) return CLINICAL_METADATA_KEYS.includes(key) && !(log.entityType === 'TherapeuticTask' && (key === 'from' || key === 'to'));
    return key !== 'updatedFields' || UPDATED_FIELDS_ACTIONS.includes(log.action);
  });
  return { ...log, metadata: Object.fromEntries(visible) };
}

@Injectable()
export class ExportsService {
  private readonly logger = new Logger(ExportsService.name);

  private readonly access: ClinicalAccessService;

  constructor(private readonly prisma: PrismaService, @Optional() access?: ClinicalAccessService) {
    this.access = access ?? new ClinicalAccessService(prisma);
  }

  private assertClinical(user: AuthUser, patientId: string) {
    return this.access.assertRoleAllowed(user.workspaceId, user, CLINICAL_ROLES, 'patient-export', 'No tienes permiso para exportar información clínica', patientId);
  }

  private assertAdmin(user: AuthUser) {
    if (!ADMIN_ROLES.includes(user.role)) throw new ForbiddenException('Solo propietarios y administradores pueden exportar el workspace');
  }

  /**
   * "Step-up authentication": exportar es la acción de mayor impacto de toda la app (saca
   * datos clínicos o administrativos completos fuera del sistema), así que además del rol
   * exigimos volver a confirmar la contraseña justo antes. Esto también obliga a que el
   * endpoint sea POST (no GET), lo que lo protege con el guard de CSRF que ya usa el resto
   * de acciones que modifican o exponen algo sensible — un GET nunca pasa por ese guard.
   */
  private async assertPasswordConfirmed(user: AuthUser, password: string) {
    const account = await this.prisma.user.findUnique({ where: { id: user.sub }, select: { passwordHash: true } });
    const passwordOk = account ? await compare(password, account.passwordHash) : false;
    if (!passwordOk) throw new UnauthorizedException('Contraseña incorrecta');
  }

  private async audit(user: AuthUser, action: string, entityType: string, entityId?: string, metadata?: object) {
    await this.prisma.auditLog.create({
      data: { workspaceId: user.workspaceId, actorId: user.sub, action, entityType, entityId, metadata: metadata ?? {} },
    });
  }

  /**
   * Arts. 15/20 RGPD: la exportación debe entregar el contenido legible, nunca "enc:v1:…".
   * 1) descifrado tipado por modelo (common/crypto/clinical-crypto.ts, la misma lista que usan
   *    los servicios); 2) red de seguridad que descifra cualquier string cifrado que quede
   *    (campo nuevo no añadido al registro) y registra SOLO la ruta, nunca el valor.
   */
  private decryptForExport<T>(payload: T, exportType: string): T {
    const { value, leakedPaths } = decryptDeep(payload);
    if (leakedPaths.length) {
      this.logger.warn(`${exportType}: campos cifrados fuera del registro de clinical-crypto.ts: ${leakedPaths.slice(0, 20).join(', ')}`);
    }
    return value;
  }

  async exportPatient(user: AuthUser, patientId: string, password: string) {
    await this.assertClinical(user, patientId);
    await this.assertPasswordConfirmed(user, password);
    // Mismo criterio que la API (ClinicalAccessService): quien trata al paciente exporta su
    // contenido clínico (sin notas internas ajenas); el autor de un proceso cerrado, solo lo suyo;
    // OWNER/ADMIN que no le tratan → 403 (la copia de custodia y la del art. 15 irán aparte).
    const { scope } = await this.access.assertCanRead(user.workspaceId, user, patientId, 'patient-export');
    const exceptional = scope.level === 'EXCEPTIONAL';
    // C5 / CA2.7: con acceso excepcional, la historia completa solo se exporta con los tres códigos
    // permitidos; con los demás, 403 auditado sin generar nada.
    if (exceptional && !(EXPORT_ALLOWED_REASONS as readonly string[]).includes(scope.exceptionalReasonCode ?? '')) {
      await this.audit(user, 'EXCEPTIONAL_ACCESS_EXPORT_DENIED', 'Patient', patientId, { exceptionalAccessId: scope.exceptionalAccessId, reasonCode: scope.exceptionalReasonCode });
      throw new ForbiddenException('El motivo de este acceso excepcional no permite exportar la historia completa');
    }
    const treating = readsWholeRecord(scope);
    const ws = user.workspaceId;
    const own = { workspaceId: ws, therapistId: user.sub };
    const patient = await this.prisma.patient.findFirst({
      where: { id: patientId, workspaceId: ws, deletedAt: null },
      include: {
        clinicalHistory: treating,
        clinicalProcesses: { where: treating ? { workspaceId: ws } : own, orderBy: { startedAt: 'desc' } },
        sessions: { where: treating ? { workspaceId: ws } : own, orderBy: { startsAt: 'desc' }, omit: { seriesSlotAt: true } },
        therapyGoals: treating ? { orderBy: { createdAt: 'desc' } } : false,
        // Autor de un proceso cerrado: solo tareas enlazadas a sus sesiones.
        therapeuticTasks: treating ? { orderBy: { createdAt: 'desc' } } : { where: { session: own }, orderBy: { createdAt: 'desc' } },
        clinicalAssessments: treating ? { orderBy: { administeredAt: 'desc' } } : false,
        consentRecords: { where: treating ? { workspaceId: ws } : { workspaceId: ws, createdById: user.sub }, orderBy: { createdAt: 'desc' } },
        clinicalReports: { where: treating ? { workspaceId: ws } : { workspaceId: ws, createdById: user.sub }, orderBy: { createdAt: 'desc' } },
        patientDocuments: { where: treating ? { workspaceId: ws } : { workspaceId: ws, createdById: user.sub }, orderBy: { createdAt: 'desc' } },
        // Facturación: dato administrativo, solo para OWNER/ADMIN (THERAPIST no la ve en la API).
        ...(['OWNER', 'ADMIN'].includes(user.role) ? { invoices: { where: { workspaceId: ws }, include: { lines: true, payments: true }, orderBy: { createdAt: 'desc' as const } } } : {}),
        resourceShares: treating ? { where: { workspaceId: ws }, include: { resource: true }, orderBy: { sharedAt: 'desc' } } : false,
      },
    });
    if (!patient) throw new NotFoundException('Paciente no encontrado');
    const record: any = decryptPatientRecord(patient);
    // Notas internas (proceso y resumen interno de sesión) y updatedAt: solo en lo propio.
    record.clinicalProcesses = (record.clinicalProcesses ?? []).map((process: any) => {
      if (process.therapistId === user.sub) return process;
      const { internalNotes: _hidden, updatedAt: _updatedAt, ...rest } = process;
      return rest;
    });
    record.sessions = (record.sessions ?? []).map((session: any) => {
      if (session.therapistId === user.sub) return session;
      const { internalSummary: _hidden, updatedAt: _updatedAt, ...rest } = session;
      return rest;
    });
    // El motivo de consulta de la ficha no es atribuible a un autor: solo para quien trata.
    if (!treating) delete record.consultationReason;
    // Acceso excepcional: tampoco las notas de los profesionales en tareas y escalas, ni las notas
    // de los consentimientos (en pantalla se le sirven sin ellas: vista administrativa) (CA2.2).
    if (exceptional) {
      record.consentRecords = (record.consentRecords ?? []).map(({ notes: _hidden, ...rest }: any) => rest);
      record.therapeuticTasks = (record.therapeuticTasks ?? []).map(({ clinicianNotes: _hidden, ...rest }: any) => rest);
      record.clinicalAssessments = (record.clinicalAssessments ?? []).map(({ clinicalNotes: _hidden, ...rest }: any) => rest);
    }

    const generatedAt = new Date().toISOString();
    await this.audit(user, 'PATIENT_DATA_EXPORTED', 'Patient', patientId, { generatedAt, format: 'JSON', scope: scope.level, ...(exceptional ? { exceptionalAccessId: scope.exceptionalAccessId, reasonCode: scope.exceptionalReasonCode } : {}) });
    return {
      schemaVersion: '1.0',
      exportType: 'PATIENT_CLINICAL_RECORD',
      generatedAt,
      workspaceId: user.workspaceId,
      patient: this.decryptForExport(record, 'PATIENT_CLINICAL_RECORD'),
      notice: 'Exportación clínica confidencial. Debe almacenarse y transmitirse de forma segura.',
    };
  }

  async exportWorkspace(user: AuthUser, password: string) {
    this.assertAdmin(user);
    await this.assertPasswordConfirmed(user, password);

    const workspace = await this.prisma.workspace.findUnique({
      where: { id: user.workspaceId },
      include: {
        members: { include: { user: { select: { id: true, email: true, firstName: true, lastName: true, createdAt: true } } } },
        patients: { where: { deletedAt: null }, select: { id: true, firstName: true, lastName: true, status: true, createdAt: true, updatedAt: true } },
      },
    });
    if (!workspace) throw new NotFoundException('Workspace no encontrado');

    const [sessions, invoices, resources, conversations, auditLogs] = await Promise.all([
      this.prisma.session.count({ where: { workspaceId: user.workspaceId } }),
      this.prisma.invoice.count({ where: { workspaceId: user.workspaceId } }),
      this.prisma.therapeuticResource.count({ where: { workspaceId: user.workspaceId, archivedAt: null } }),
      this.prisma.conversation.count({ where: { workspaceId: user.workspaceId } }),
      this.prisma.auditLog.findMany({ where: exportableAuditWhere(user), orderBy: { createdAt: 'desc' }, take: 1000 }),
    ]);
    const generatedAt = new Date().toISOString();
    await this.audit(user, 'WORKSPACE_DATA_EXPORTED', 'Workspace', user.workspaceId, { generatedAt, format: 'JSON' });
    return {
      schemaVersion: '1.0', exportType: 'WORKSPACE_ADMIN_EXPORT', generatedAt,
      workspace: { id: workspace.id, name: workspace.name, createdAt: workspace.createdAt, updatedAt: workspace.updatedAt },
      // Hoy no incluye campos cifrados (solo datos administrativos), pero pasa por la misma red
      // de seguridad por si en el futuro se añade alguno.
      members: this.decryptForExport(workspace.members, 'WORKSPACE_ADMIN_EXPORT'),
      patients: this.decryptForExport(workspace.patients, 'WORKSPACE_ADMIN_EXPORT'),
      // Sin las notas internas archivadas de profesionales anteriores, ni su recuento: su devolución
      // depende de la futura exportación clínica completa H1.
      inventory: { sessions, invoices, resources, conversations },
      recentAuditLogs: this.decryptForExport(auditLogs.map((log) => exportableMetadata(log, user.sub)), 'WORKSPACE_ADMIN_EXPORT'),
      notice: 'Esta exportación administrativa no sustituye a una copia de seguridad de PostgreSQL. El registro de actividad no incluye las anotaciones en las citas ni las notas internas de otros profesionales, y en lo clínico que han editado otras personas no detalla qué campos cambiaron.',
    };
  }

  async getPilotReadiness(user: AuthUser) {
    this.assertAdmin(user);
    const [members, patients, futureSessions, portalAccounts, pendingConsents, overdueInvoices] = await Promise.all([
      this.prisma.workspaceMember.count({ where: { workspaceId: user.workspaceId, status: 'ACTIVE' } }),
      this.prisma.patient.count({ where: { workspaceId: user.workspaceId, deletedAt: null } }),
      this.prisma.session.count({ where: { workspaceId: user.workspaceId, startsAt: { gt: new Date() }, status: 'SCHEDULED' } }),
      this.prisma.patientPortalAccount.count({ where: { workspaceId: user.workspaceId, isActive: true } }),
      this.prisma.consentRecord.count({ where: { workspaceId: user.workspaceId, status: 'PENDING' } }),
      this.prisma.invoice.count({ where: { workspaceId: user.workspaceId, status: 'OVERDUE' } }),
    ]);
    return {
      generatedAt: new Date().toISOString(),
      checks: [
        { key: 'team', label: 'Equipo configurado', status: members > 0 ? 'READY' : 'BLOCKED', detail: `${members} miembro(s)` },
        { key: 'patients', label: 'Pacientes de piloto cargados', status: patients > 0 ? 'READY' : 'PENDING', detail: `${patients} paciente(s)` },
        { key: 'agenda', label: 'Agenda preparada', status: futureSessions > 0 ? 'READY' : 'PENDING', detail: `${futureSessions} cita(s) futura(s)` },
        { key: 'portal', label: 'Portal del paciente activado', status: portalAccounts > 0 ? 'READY' : 'PENDING', detail: `${portalAccounts} cuenta(s)` },
        { key: 'consents', label: 'Consentimientos pendientes revisados', status: pendingConsents === 0 ? 'READY' : 'WARNING', detail: `${pendingConsents} pendiente(s)` },
        { key: 'billing', label: 'Facturación sin incidencias vencidas', status: overdueInvoices === 0 ? 'READY' : 'WARNING', detail: `${overdueInvoices} vencida(s)` },
        { key: 'backup', label: 'Backup operativo verificado', status: 'MANUAL', detail: 'Ejecutar scripts/backup-postgres.sh y restore-check.sh' },
      ],
    };
  }
}
