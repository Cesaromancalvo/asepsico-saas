import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { ClinicalProcessStatus, Prisma, SessionStatus } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { closePendingRequestsOfProcess } from '../scheduling/appointment-request-lifecycle.util';
import { notifyPatientOfBulkCancellation } from '../notifications/patient-cancellation-notice.util';
import { lockPatientBooking, lockTherapistSchedule } from '../scheduling/schedule-lock.util';
import { AuthUser } from '../common/decorators/current-user.decorator';
import { encryptField } from '../common/crypto/field-encryption';
import { decryptProcess, decryptSession } from '../common/crypto/clinical-crypto';
import { ClinicalAccessService, isClinicalProfile, readsWholeRecord } from '../clinical-access/clinical-access.service';
import { CreateClinicalProcessDto } from './dto/create-clinical-process.dto';
import { UpdateClinicalProcessDto } from './dto/update-clinical-process.dto';
import { ClinicalProcessStatusValue } from './dto/change-clinical-process-status.dto';
import { ListClinicalProcessesQueryDto } from './dto/list-clinical-processes-query.dto';
import { PATIENT_VIEW_SELECT, projectSelect, toPatientView } from '../patients/patient-view.util';
import { SESSION_BUSY_SELECT, SESSION_SUMMARY_SELECT } from '../sessions/session-view.util';
import { OpeningDecision, OpeningDeniedSignal, decideOpening, hasForeignHistory, lockPatientForOpening, recordOpeningOverHistory } from './process-opening';

/** Código del 403 al abrir o reactivar un proceso sobre historia ajena sin ser OWNER/ADMIN (H6). */
export const PATIENT_HAS_FOREIGN_HISTORY = 'PATIENT_HAS_FOREIGN_HISTORY';

/** Código del 409 al cerrar o dar de alta un proceso con citas futuras programadas. */
export const PROCESS_HAS_FUTURE_SESSIONS = 'PROCESS_HAS_FUTURE_SESSIONS';

// Roles que entran en este módulo. ASSISTANT nunca. OWNER/ADMIN entran para operaciones
// ADMINISTRATIVAS (quién atiende a quién, estado, reasignación); el contenido clínico del proceso
// lo decide ClinicalAccessService (clínico con proceso activo, o autor para lo suyo).
const CLINICAL_ACCESS_ROLES = ['OWNER', 'ADMIN', 'THERAPIST'];
const ADMIN_ROLES = ['OWNER', 'ADMIN'];

// Campos de contenido clínico del proceso (el título también: puede revelar el motivo).
const CLINICAL_FIELDS = ['title', 'consultationReason', 'goals', 'internalNotes'] as const;

/** Vista administrativa de un proceso: sin título ni narrativa clínica. */
const CLINICAL_PROCESS_ADMIN_SELECT = {
  id: true, workspaceId: true, patientId: true, therapistId: true, modality: true, frequency: true,
  status: true, startedAt: true, endedAt: true, createdAt: true, updatedAt: true,
} as const;

// CLOSED es terminal a propósito: si un proceso se cierra por error no se "deshace" reabriéndolo,
// se documenta y se abre uno nuevo. DISCHARGED sí puede reabrirse (el paciente vuelve a consulta).
const ALLOWED_TRANSITIONS: Record<ClinicalProcessStatus, ClinicalProcessStatusValue[]> = {
  ACTIVE: ['PAUSED', 'DISCHARGED', 'CLOSED'],
  PAUSED: ['ACTIVE', 'DISCHARGED', 'CLOSED'],
  DISCHARGED: ['ACTIVE'],
  CLOSED: [],
};

// consultationReason, goals e internalNotes se cifran en reposo (lista única en
// common/crypto/clinical-crypto.ts).

/**
 * Fila de GET /clinical-processes (listado). Sin consultationReason, goals ni internalNotes y
 * con las sesiones solo como metadatos (sin notes ni internalSummary): los listados nunca
 * devuelven narrativa clínica (regla dura 2). El contenido completo está en GET /clinical-processes/:id.
 */
const CLINICAL_PROCESS_LIST_SELECT = {
  id: true,
  workspaceId: true,
  patientId: true,
  therapistId: true,
  title: true,
  modality: true,
  frequency: true,
  status: true,
  startedAt: true,
  endedAt: true,
  createdAt: true,
  updatedAt: true,
  patient: { select: { id: true, firstName: true, lastName: true, email: true, phone: true } },
  therapist: { select: { id: true, firstName: true, lastName: true } },
  _count: { select: { sessions: true } },
} as const satisfies Prisma.ClinicalProcessSelect;

const CLINICAL_PROCESS_LIST_PROJECTION = { ...CLINICAL_PROCESS_LIST_SELECT, sessions: { select: SESSION_SUMMARY_SELECT } };

@Injectable()
export class ClinicalProcessesService {
  private readonly access: ClinicalAccessService;

  constructor(private prisma: PrismaService, @Optional() access?: ClinicalAccessService) {
    this.access = access ?? new ClinicalAccessService(prisma);
  }

  async list(workspaceId: string, actor: AuthUser, query: ListClinicalProcessesQueryDto) {
    await this.assertClinicalAccess(workspaceId, actor, 'clinical-processes-list');
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 20;
    const { isClinician, treatingPatientIds } = await this.access.listingContext(workspaceId, actor);
    const treating = [...treatingPatientIds];
    // Procesos cuyo contenido (título incluido) puede leer: los suyos y los de pacientes que trata.
    const readable: Prisma.ClinicalProcessWhereInput = isClinician
      ? { OR: [{ therapistId: actor.sub }, { patientId: { in: treating } }] }
      : { id: { in: [] } };

    const where: Prisma.ClinicalProcessWhereInput = {
      workspaceId,
      // Un THERAPIST solo lista los suyos y los de pacientes que trata (sea cual sea el
      // therapistId que pida por query). OWNER/ADMIN listan todos, como vista administrativa.
      ...(actor.role === 'THERAPIST' ? { AND: [{ OR: [{ therapistId: actor.sub }, { patientId: { in: treating } }] }] } : {}),
      ...(query.patientId ? { patientId: query.patientId } : {}),
      ...(query.therapistId ? { therapistId: query.therapistId } : {}),
      ...(query.status ? { status: query.status } : {}),
      ...(query.q
        ? {
            OR: [
              // Buscar por título solo dentro de lo que puede leer (si no, el filtro revelaría
              // el título de procesos ajenos).
              { AND: [readable, { title: { contains: query.q, mode: 'insensitive' } }] },
              // No se busca dentro de consultationReason: al estar cifrado en la base de
              // datos, un "contains" sobre el texto cifrado nunca encontraría coincidencias
              // reales y daría resultados silenciosamente incompletos. Si en el futuro hace
              // falta buscar por contenido clínico, se necesita un índice de búsqueda aparte
              // (p. ej. tokens con hash determinista), no comparar contra el cifrado directo.
              {
                patient: {
                  OR: [
                    { firstName: { contains: query.q, mode: 'insensitive' } },
                    { lastName: { contains: query.q, mode: 'insensitive' } },
                  ],
                },
              },
            ],
          }
        : {}),
    };

    const [data, total] = await Promise.all([
      this.prisma.clinicalProcess.findMany({
        where,
        orderBy: [{ status: 'asc' }, { updatedAt: 'desc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
        select: {
          ...CLINICAL_PROCESS_LIST_SELECT,
          sessions: { select: SESSION_SUMMARY_SELECT, orderBy: { startsAt: 'desc' }, take: 5 },
        },
      }),
      this.prisma.clinicalProcess.count({ where }),
    ]);

    // Lista blanca también sobre la respuesta: ni notas de sesión ni narrativa del proceso,
    // aunque una consulta futura trajera la fila completa. Nada que descifrar en un listado.
    const canRead = (row: { therapistId: string; patientId: string }) =>
      isClinician && (row.therapistId === actor.sub || treatingPatientIds.has(row.patientId));
    return { data: data.map((row) => {
      const projected = projectSelect<typeof row>(row, CLINICAL_PROCESS_LIST_PROJECTION);
      const readableRow = canRead(row);
      return { ...projected, title: readableRow ? projected.title : null, canReadClinical: readableRow };
    }), meta: { page, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)) } };
  }

  async get(workspaceId: string, actor: AuthUser, id: string) {
    await this.assertClinicalAccess(workspaceId, actor, 'clinical-process');
    const process = await this.prisma.clinicalProcess.findFirst({
      where: { id, workspaceId },
      include: {
        // Vista general del paciente: sin consultationReason (se sirve solo desde
        // GET /patients/:id/consultation-reason). El del proceso sí va: es su detalle clínico.
        patient: { select: PATIENT_VIEW_SELECT },
        therapist: { select: { id: true, firstName: true, lastName: true, email: true } },
        sessions: { where: { workspaceId }, orderBy: { startsAt: 'desc' }, omit: { seriesSlotAt: true } },
        _count: { select: { sessions: true } },
      },
    });
    if (!process) throw new NotFoundException('Proceso clínico no encontrado');

    // Autor (clínico) → todo lo suyo; clínico que trata al paciente → el proceso en solo lectura y
    // SIN notas internas ajenas; cualquier otro (OWNER/ADMIN que no trata...) → 403 auditado.
    const scope = await this.access.resolveScope(workspaceId, actor, process.patientId, 'clinical-process');
    const isAuthor = process.therapistId === actor.sub;
    if (!scope || (!isAuthor && !readsWholeRecord(scope))) {
      await this.access.auditDenied(workspaceId, actor, 'clinical-process', scope ? 'NOT_AUTHOR' : 'NO_PROCESS', process.patientId);
      throw new ForbiddenException('No tienes acceso al contenido clínico de este proceso');
    }

    // Lectura de un proceso ajeno por un clínico que trata al paciente (co-terapeuta, solo lectura y
    // sin notas internas): queda auditada. EXCEPTIONAL ya la audita resolveScope.
    if (!isAuthor && scope.level === 'TREATING') {
      await this.prisma.auditLog.create({
        data: {
          workspaceId, actorId: actor.sub, action: 'CLINICAL_PROCESS_READ_NOT_AUTHOR', entityType: 'ClinicalProcess', entityId: process.id,
          metadata: { patientId: process.patientId, authorId: process.therapistId },
        },
      });
    }

    // Notas internas de un profesional anterior (archivadas al reasignar): solo un indicador, nunca
    // el contenido. Ni el destino ni OWNER/ADMIN las leen por esta vía.
    const previousAuthorNotes = await this.prisma.clinicalProcessPrivateNote.count({
      where: { workspaceId, processId: process.id, authorId: { not: actor.sub } },
    });

    const { internalNotes, ...rest } = decryptProcess({ ...process, patient: toPatientView(process.patient) });
    const sessions = (process.sessions ?? []).map((session) => {
      const decrypted = decryptSession(session);
      if (session.therapistId === actor.sub) return decrypted;
      // Resumen interno de otro profesional: nota interna, solo su autor.
      const { internalSummary: _hidden, ...visible } = decrypted;
      return visible;
    });
    return {
      ...rest,
      ...(isAuthor ? { internalNotes } : {}),
      hasPreviousAuthorNotes: previousAuthorNotes > 0,
      sessions,
      readOnly: !(isAuthor && process.status === 'ACTIVE' && scope.level === 'TREATING'),
    };
  }

  async create(workspaceId: string, actor: AuthUser, dto: CreateClinicalProcessDto) {
    await this.assertClinicalAccess(workspaceId, actor, 'clinical-process-create');
    const patient = await this.prisma.patient.findFirst({ where: { id: dto.patientId, workspaceId, status: { not: 'ARCHIVED' } } });
    if (!patient) throw new NotFoundException('Paciente no encontrado o archivado');

    const therapistId = this.resolveTherapistId(actor, dto.therapistId);
    await this.assertClinicianMember(workspaceId, therapistId);
    // Abrir un proceso a nombre de otro profesional es una operación administrativa: el contenido
    // clínico (motivo, objetivos, notas internas) solo lo escribe el propio profesional.
    const ownProcess = therapistId === actor.sub;
    if (!ownProcess && (dto.consultationReason !== undefined || dto.goals !== undefined || dto.internalNotes !== undefined)) {
      await this.access.auditDenied(workspaceId, actor, 'clinical-process-create', 'NOT_AUTHOR', dto.patientId);
      throw new ForbiddenException('El contenido clínico del proceso solo lo registra el profesional responsable');
    }

    try {
      return await this.prisma.$transaction(async (tx) => {
        // H6: lock por paciente + regla de la historia ajena, dentro de la transacción (CA6.8).
        await lockPatientForOpening(tx, workspaceId, dto.patientId);
        const foreign = await hasForeignHistory(tx, { workspaceId, patientId: dto.patientId, targetTherapistId: therapistId });
        const decision = await decideOpening(tx, actor, workspaceId, foreign, dto.openingReasonCode);
        if (decision.kind === 'DENIED') throw new OpeningDeniedSignal(dto.patientId);
        const overHistory = decision.kind === 'OVER_HISTORY';
        const now = new Date();
        const process = await tx.clinicalProcess.create({
          data: {
            workspaceId,
            patientId: dto.patientId,
            therapistId,
            title: dto.title,
            consultationReason: encryptField(dto.consultationReason),
            goals: encryptField(dto.goals),
            internalNotes: encryptField(dto.internalNotes),
            modality: dto.modality,
            frequency: dto.frequency,
            startedAt: dto.startedAt ? new Date(dto.startedAt) : undefined,
            // Solo se guarda en aperturas sobre historia ajena; el alta normal queda en null (CA6.4).
            openingReasonCode: overHistory ? decision.reasonCode : null,
          },
        });
        await tx.auditLog.create({
          data: { workspaceId, actorId: actor.sub, action: 'CLINICAL_PROCESS_CREATED', entityType: 'ClinicalProcess', entityId: process.id, metadata: { patientId: dto.patientId, therapistId, selfAssigned: ownProcess, overHistory } },
        });
        if (overHistory) {
          await recordOpeningOverHistory(tx, {
            workspaceId, actor, actorRole: decision.actorRole, patientId: dto.patientId, clinicalProcessId: process.id,
            targetTherapistId: therapistId, reasonCode: decision.reasonCode, kind: 'OPENED', now,
          });
        }
        return ownProcess ? decryptProcess(process) : toAdminView(process);
      });
    } catch (error) {
      await this.auditOpeningDenied(workspaceId, actor, error);
      throw error;
    }
  }

  async update(workspaceId: string, actor: AuthUser, id: string, dto: UpdateClinicalProcessDto) {
    await this.assertClinicalAccess(workspaceId, actor, 'clinical-process-write');
    const process = await this.getRaw(workspaceId, id);
    const isAuthor = process.therapistId === actor.sub;
    const clinicalChange = CLINICAL_FIELDS.some((field) => dto[field] !== undefined);

    // Reasignar cambiaría el autor del proceso entero: el nuevo profesional heredaría las notas
    // internas y la ventana de mensajes del anterior, y este perdería su lectura. Hasta que exista
    // la reasignación controlada, se rechaza y se pide cerrar el proceso y abrir uno nuevo.
    if (dto.therapistId !== undefined && dto.therapistId !== process.therapistId) {
      throw new BadRequestException('No se puede cambiar el profesional de un proceso: cierra el proceso y abre uno nuevo');
    }

    if (clinicalChange) {
      // Contenido clínico: solo el autor, clínico, que trata al paciente, con ESTE proceso activo.
      if (!isAuthor) {
        await this.access.auditDenied(workspaceId, actor, 'clinical-process-write', 'NOT_AUTHOR', process.patientId);
        throw new ForbiddenException('No puedes modificar el contenido clínico del proceso de otro profesional');
      }
      await this.access.assertTreating(workspaceId, actor, process.patientId, 'clinical-process-write');
      if (process.status === 'PAUSED' || process.status === 'DISCHARGED') {
        throw new ForbiddenException('Solo lectura: reactiva el proceso para modificar su contenido clínico');
      }
    } else {
      await this.assertCanManage(workspaceId, actor, process.therapistId);
    }

    if (process.status === 'CLOSED') throw new BadRequestException('No se puede editar un proceso cerrado');
    if (dto.patientId && dto.patientId !== process.patientId) throw new BadRequestException('No se puede cambiar el paciente de un proceso existente');

    const data: Prisma.ClinicalProcessUncheckedUpdateManyInput = {
      title: dto.title,
      consultationReason: dto.consultationReason !== undefined ? encryptField(dto.consultationReason) : undefined,
      goals: dto.goals !== undefined ? encryptField(dto.goals) : undefined,
      internalNotes: dto.internalNotes !== undefined ? encryptField(dto.internalNotes) : undefined,
      modality: dto.modality,
      frequency: dto.frequency,
      startedAt: dto.startedAt ? new Date(dto.startedAt) : undefined,
    };

    // updateMany + comprobación de count, en vez de update({where:{id}}): así el filtro por
    // workspaceId se aplica también en la escritura, no solo en la comprobación previa. Y con el
    // profesional y el estado comprobados arriba: si cambiaron entretanto, 409 y no se escribe.
    const { count } = await this.prisma.clinicalProcess.updateMany({
      where: { id, workspaceId, therapistId: process.therapistId, status: process.status },
      data,
    });
    if (count === 0) throw new ConflictException('El proceso ha cambiado mientras se actualizaba; recarga e inténtalo de nuevo');

    await this.prisma.auditLog.create({ data: { workspaceId, actorId: actor.sub, action: 'CLINICAL_PROCESS_UPDATED', entityType: 'ClinicalProcess', entityId: id, metadata: { updatedFields: Object.keys(dto) } } });
    const saved = await this.getRaw(workspaceId, id);
    return isAuthor && saved.therapistId === actor.sub ? decryptProcess(saved) : toAdminView(saved);
  }

  /**
   * Cambio de estado. Al cerrar o dar de alta (CLOSED / DISCHARGED) con citas futuras programadas
   * del proceso, no cierra a ciegas: 409 PROCESS_HAS_FUTURE_SESSIONS con esas citas (solo
   * metadatos), salvo `cancelFutureSessions: true`, que las cancela en la MISMA transacción que el
   * cambio de estado, con auditoría por cita. Las citas pasadas que sigan SCHEDULED no se tocan
   * (quedan para marcarlas como realizadas o ausencia), pero ya no se pueden reprogramar.
   */
  async changeStatus(workspaceId: string, actor: AuthUser, id: string, status: ClinicalProcessStatusValue, options: { cancelFutureSessions?: boolean; openingReasonCode?: unknown } = {}) {
    await this.assertClinicalAccess(workspaceId, actor, 'clinical-process-status');
    const process = await this.getRaw(workspaceId, id);
    // Estado del proceso: operación de gestión (OWNER/ADMIN) o del propio profesional clínico.
    await this.assertCanManage(workspaceId, actor, process.therapistId);
    const view = (row: typeof process) => (row.therapistId === actor.sub ? decryptProcess(row) : toAdminView(row));

    if (process.status === status) return view(process);

    const allowed = ALLOWED_TRANSITIONS[process.status] ?? [];
    if (!allowed.includes(status)) {
      throw new BadRequestException(`No se puede pasar de ${process.status} a ${status}`);
    }

    const now = new Date();
    const endedAt = status === 'DISCHARGED' || status === 'CLOSED' ? now : null;
    // pausedAt marca el fin de la ventana de un proceso en pausa (no depende de updatedAt, que
    // cualquier cambio administrativo movería). Se limpia al salir de la pausa.
    const pausedAt = status === 'PAUSED' ? now : null;
    const closing = status === 'DISCHARGED' || status === 'CLOSED';

    try {
    await this.prisma.$transaction(async (tx) => {
      // 0) Mismo orden de locks que la reserva del portal (paciente -> profesional -> proceso):
      //    sin esto, una solicitud que caduca tomaba filas de solicitud y luego el proceso, y este
      //    cierre al revés (proceso y luego solicitudes) -> interbloqueo.
      await lockPatientBooking(tx, workspaceId, process.patientId);
      await lockTherapistSchedule(tx, workspaceId, process.therapistId);
      // 0b) H6 (CA6.7): reactivar con procesos POSTERIORES de otros autores = apertura sobre
      //    historia ajena. Lock por paciente y misma regla que el alta.
      let opening: OpeningDecision = { kind: 'NORMAL' };
      if (status === 'ACTIVE') {
        await lockPatientForOpening(tx, workspaceId, process.patientId);
        const foreign = await hasForeignHistory(tx, { workspaceId, patientId: process.patientId, targetTherapistId: process.therapistId, createdAfter: process.createdAt, excludeProcessId: id });
        opening = await decideOpening(tx, actor, workspaceId, foreign, options.openingReasonCode);
        if (opening.kind === 'DENIED') throw new OpeningDeniedSignal(process.patientId);
      }

      // 1) Compare-and-set del estado, acotado al workspace (nunca solo por id). Va PRIMERO: el
      //    UPDATE bloquea la fila del proceso hasta el commit, y la creación/reprogramación de
      //    citas toca esa misma fila exigiendo ACTIVE, así que no puede colarse una cita nueva
      //    entre la lectura de las citas futuras y el cierre.
      const { count } = await tx.clinicalProcess.updateMany({ where: { id, workspaceId, status: process.status }, data: { status, endedAt, pausedAt } });
      if (count === 0) throw new ConflictException('El proceso ha cambiado mientras se actualizaba; recarga e inténtalo de nuevo');

      // 2) Citas futuras programadas, leídas ya con la fila bloqueada. Si las hay y no se pidió
      //    cancelarlas, el 409 revierte también el paso 1.
      const futureWhere: Prisma.SessionWhereInput = { workspaceId, clinicalProcessId: id, status: SessionStatus.SCHEDULED, startsAt: { gte: now } };
      const future = closing
        ? await tx.session.findMany({ where: futureWhere, orderBy: { startsAt: 'asc' }, select: SESSION_BUSY_SELECT })
        : [];
      if (future.length && options.cancelFutureSessions !== true) {
        throw new ConflictException({
          statusCode: 409,
          error: 'Conflict',
          code: PROCESS_HAS_FUTURE_SESSIONS,
          message: `El proceso tiene ${future.length} cita(s) futura(s) programada(s). Cancélalas o confirma su cancelación al cerrar el proceso.`,
          sessions: future.map((session) => projectSelect<Record<string, unknown>>(session, SESSION_BUSY_SELECT)),
        });
      }

      const cancelledIds = future.map((session) => session.id);

      // Criterio 21 de la reserva desde el portal: un proceso que deja de estar ACTIVO no deja
      // solicitudes de cita pendientes. Las que tocan una cita que se cancela aquí no llevan aviso
      // propio: el paciente recibe uno solo, el de citas canceladas, más abajo.
      let newRequestRejected = false;
      if (status !== 'ACTIVE') {
        ({ newRequestRejected } = await closePendingRequestsOfProcess(tx, workspaceId, id, actor.sub, `CLINICAL_PROCESS_${status}`, cancelledIds));
      }

      if (cancelledIds.length) {
        const { count: cancelled } = await tx.session.updateMany({
          where: { ...futureWhere, id: { in: cancelledIds } },
          data: { status: SessionStatus.CANCELLED },
        });
        if (cancelled !== cancelledIds.length) {
          throw new ConflictException('Las citas del proceso han cambiado mientras se cerraba; recarga e inténtalo de nuevo');
        }
        await tx.auditLog.createMany({
          data: cancelledIds.map((sessionId) => ({
            workspaceId, actorId: actor.sub, action: 'SESSION_STATUS_CHANGED', entityType: 'Session', entityId: sessionId,
            metadata: { from: SessionStatus.SCHEDULED, to: SessionStatus.CANCELLED, reason: `CLINICAL_PROCESS_${status}`, clinicalProcessId: id },
          })),
        });
        // Un solo aviso en el portal, sin mencionar el cierre. Sin correo ni SMS.
        await notifyPatientOfBulkCancellation(tx, { workspaceId, patientId: process.patientId, sessionIds: cancelledIds, newRequestRejected, now });
      }

      await tx.auditLog.create({
        data: { workspaceId, actorId: actor.sub, action: 'CLINICAL_PROCESS_STATUS_CHANGED', entityType: 'ClinicalProcess', entityId: id, metadata: { from: process.status, to: status, cancelledFutureSessions: cancelledIds.length, patientPortalNotice: cancelledIds.length > 0 } },
      });
      if (opening.kind === 'OVER_HISTORY') {
        await recordOpeningOverHistory(tx, {
          workspaceId, actor, actorRole: opening.actorRole, patientId: process.patientId, clinicalProcessId: id,
          targetTherapistId: process.therapistId, reasonCode: opening.reasonCode, kind: 'REACTIVATED', now,
        });
      }
    });
    } catch (error) {
      await this.auditOpeningDenied(workspaceId, actor, error);
      throw error;
    }
    return view(await this.getRaw(workspaceId, id));
  }

  /**
   * H6 (CA6.1, CA6.7): apertura o reactivación denegada por historia ajena → 403 auditado. Se
   * audita FUERA de la transacción revertida para que el rastro quede (actor, paciente, sin texto).
   */
  private async auditOpeningDenied(workspaceId: string, actor: AuthUser, error: unknown) {
    if (!(error instanceof OpeningDeniedSignal)) return;
    await this.access.auditDenied(workspaceId, actor, 'clinical-process-open-over-history', 'FOREIGN_HISTORY', error.patientId);
    throw new ForbiddenException({
      statusCode: 403,
      error: 'Forbidden',
      code: PATIENT_HAS_FOREIGN_HISTORY,
      message: 'Este paciente tiene historia con otro profesional. Pide a la dirección de la consulta que te abra el proceso.',
    });
  }

  private assertClinicalAccess(workspaceId: string, actor: AuthUser, resource: string) {
    return this.access.assertRoleAllowed(workspaceId, actor, CLINICAL_ACCESS_ROLES, resource, 'Tu rol no tiene acceso a procesos clínicos');
  }

  /**
   * Gestión administrativa del proceso (estado, modalidad, frecuencia, reasignación): OWNER/ADMIN
   * de cualquiera; el propio profesional solo del suyo y solo si sigue siendo clínico.
   */
  private async assertCanManage(workspaceId: string, actor: AuthUser, therapistId: string) {
    if (ADMIN_ROLES.includes(actor.role)) return;
    if (actor.sub === therapistId && (await this.access.isClinician(workspaceId, actor))) return;
    throw new ForbiddenException('No puedes gestionar el proceso clínico de otro profesional');
  }

  /** El profesional responsable de un proceso debe ser miembro clínico del workspace. */
  private async assertClinicianMember(workspaceId: string, userId: string) {
    const membership = await this.prisma.workspaceMember.findFirst({ where: { workspaceId, userId, status: 'ACTIVE' }, select: { role: true, isClinician: true } });
    if (!membership) throw new BadRequestException('El terapeuta no pertenece al espacio de trabajo');
    if (!isClinicalProfile(membership)) {
      throw new BadRequestException('El profesional indicado no está marcado como profesional clínico');
    }
  }

  /**
   * Como get(), pero sin el include pesado: para uso interno cuando el caller ya validó el rol.
   * Devuelve los campos todavía cifrados a propósito — quien llame a getRaw() para volver a
   * escribir (update/changeStatus) no debe descifrar y recifrar sin necesidad; solo se
   * descifra en el punto final antes de devolver la respuesta al cliente.
   */
  private async getRaw(workspaceId: string, id: string) {
    const process = await this.prisma.clinicalProcess.findFirst({ where: { id, workspaceId } });
    if (!process) throw new NotFoundException('Proceso clínico no encontrado');
    return process;
  }

  private resolveTherapistId(actor: AuthUser, requested?: string): string {
    if (actor.role === 'THERAPIST') {
      if (requested && requested !== actor.sub) {
        throw new ForbiddenException('Un terapeuta solo puede abrir procesos clínicos a su propio nombre');
      }
      return actor.sub;
    }
    if (!requested) throw new BadRequestException('therapistId es obligatorio para abrir un proceso en nombre de un profesional');
    return requested;
  }
}

/** Vista administrativa de un proceso (respuestas a quien no es su autor): sin contenido clínico. */
function toAdminView<T extends Record<string, any>>(process: T) {
  return projectSelect<Record<string, unknown>>(process, CLINICAL_PROCESS_ADMIN_SELECT);
}
