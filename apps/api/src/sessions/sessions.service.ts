import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import {
  Prisma,
  SessionStatus,
  SessionType,
} from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { AuthUser } from '../common/decorators/current-user.decorator';
import { assertStaffRole } from '../common/auth/assert-staff-role';
import { encryptField } from '../common/crypto/field-encryption';
import { decryptSession } from '../common/crypto/clinical-crypto';
import { CreateSessionDto } from './dto/create-session.dto';
import { RescheduleSessionDto } from './dto/reschedule-session.dto';
import { ListSessionsQueryDto } from './dto/list-sessions-query.dto';
import { ClosingStatus } from './dto/close-session.dto';
import { UpdateSessionNotesDto } from './dto/update-session-notes.dto';
import { SESSION_ADMIN_DETAIL_SELECT, SESSION_LIST_SELECT, SESSION_RECEPTION_SELECT, isReceptionRole, toReceptionSession } from './session-view.util';
import { projectSelect } from '../patients/patient-view.util';
import { ClinicalAccessService, readsWholeRecord } from '../clinical-access/clinical-access.service';
import { findScheduleConflict, lockTherapistSchedule } from '../scheduling/schedule-lock.util';
import { closePendingRequestsOfCancelledSession, rejectPendingRequestsOfSession } from '../scheduling/appointment-request-lifecycle.util';
import { assertRescheduleTarget, notifyPatientOfReschedule, rescheduleError } from './session-reschedule.util';
import { notifyStaffOfAppointmentChange, slot } from '../notifications/appointment-change-notice.util';
import { notifyPatientOfCancellation } from '../notifications/patient-cancellation-notice.util';

const THERAPIST_CAPABLE_ROLES = [
  'OWNER',
  'ADMIN',
  'THERAPIST',
];

// Roles que PUEDEN llegar a ver contenido clínico de la sesión (notes, internalSummary, título
// del proceso). No basta con el rol: lo decide ClinicalAccessService (clínico con proceso activo
// con el paciente, o autor de la sesión). ASSISTANT o rol desconocido: nunca.
const CLINICAL_ROLES = ['OWNER', 'ADMIN', 'THERAPIST'];

function isClinicalRole(actor: Pick<AuthUser, 'role'>): boolean {
  return CLINICAL_ROLES.includes(actor?.role);
}

/**
 * Las notas de sesión son contenido clínico: un rol no clínico que las envíe al crear o
 * reprogramar → 403 antes de leer o escribir nada (null o '' también cuentan: borrarlas es
 * escribirlas).
 */
function assertCanWriteSessionNotes(actor: Pick<AuthUser, 'role'>, dto: { notes?: unknown }) {
  if (dto.notes !== undefined && !isClinicalRole(actor)) {
    throw new ForbiddenException('No tienes permiso para registrar notas de sesión');
  }
}

// notes e internalSummary se cifran en reposo (lista única en common/crypto/clinical-crypto.ts).

/**
 * Dentro de la transacción que crea o mueve una cita: toca la fila del proceso exigiendo que siga
 * ACTIVO. El UPDATE bloquea la fila hasta el commit, igual que el cierre del proceso (que también
 * la actualiza primero), así que crear/reprogramar y cerrar quedan serializados: o la cita entra
 * antes y el cierre la ve (409 o cancelación), o el cierre gana y aquí count = 0 → 400.
 */
async function lockActiveProcess(tx: Prisma.TransactionClient, workspaceId: string, clinicalProcessId: string | null | undefined) {
  if (!clinicalProcessId) {
    throw rescheduleError(400, 'PROCESS_NOT_ACTIVE', 'La sesión no pertenece a ningún proceso clínico activo');
  }
  const { count } = await tx.clinicalProcess.updateMany({
    where: { id: clinicalProcessId, workspaceId, status: 'ACTIVE' },
    data: { updatedAt: new Date() },
  });
  if (count === 0) {
    throw rescheduleError(400, 'PROCESS_NOT_ACTIVE', 'Solo se pueden programar o mover sesiones de un proceso clínico activo');
  }
}

/**
 * Con el lock de la agenda del profesional ya tomado: la franja no puede pisar otra cita no
 * cancelada (400, como siempre) ni una solicitud de cita del portal pendiente (409: hay que
 * aprobarla o rechazarla antes). Los bloqueos de disponibilidad no impiden citar desde la agenda:
 * solo dejan de ofrecerse en el portal.
 */
async function assertSlotFree(
  tx: Prisma.TransactionClient,
  workspaceId: string,
  therapistId: string,
  startsAt: Date,
  endsAt: Date,
  excludeSessionId?: string,
) {
  const conflict = await findScheduleConflict(tx, { workspaceId, therapistId, startsAt, endsAt, excludeSessionId, includeBlocks: false });
  if (conflict === 'SESSION') {
    throw rescheduleError(400, 'SESSION_OVERLAP', 'El profesional ya tiene una sesión en ese horario');
  }
  if (conflict === 'REQUEST') {
    throw new ConflictException({
      statusCode: 409,
      error: 'Conflict',
      code: 'SLOT_NOT_AVAILABLE',
      message: 'Hay una solicitud de cita pendiente en ese horario: apruébala o recházala antes',
    });
  }
}

@Injectable()
export class SessionsService {
  private readonly access: ClinicalAccessService;

  constructor(private prisma: PrismaService, @Optional() access?: ClinicalAccessService) {
    this.access = access ?? new ClinicalAccessService(prisma);
  }

  /**
   * Las notas de sesión solo las escribe el profesional de la sesión, clínico y tratando al
   * paciente (proceso ACTIVO). Ni OWNER/ADMIN por serlo, ni otro terapeuta.
   */
  private async assertCanWriteNotesFor(workspaceId: string, actor: AuthUser, therapistId: string, patientId: string) {
    if (therapistId !== actor.sub) {
      await this.access.auditDenied(workspaceId, actor, 'session-notes', 'NOT_AUTHOR', patientId);
      throw new ForbiddenException('Solo el profesional de la sesión puede registrar sus notas');
    }
    await this.access.assertTreating(workspaceId, actor, patientId, 'session-notes');
  }

  async list(
    workspaceId: string,
    actor: AuthUser,
    query: ListSessionsQueryDto,
  ) {
    assertStaffRole(actor);
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 50;

    const where: Prisma.SessionWhereInput = {
      workspaceId,

      ...(query.patientId
        ? { patientId: query.patientId }
        : {}),

      // Un THERAPIST solo ve sus propias sesiones, sea cual sea el therapistId que pida por
      // query (evita que pueda "curiosear" pasando el id de otro compañero).
      ...(actor.role === 'THERAPIST'
        ? { therapistId: actor.sub }
        : query.therapistId
          ? { therapistId: query.therapistId }
          : {}),

      ...(query.status
        ? { status: query.status }
        : {}),

      ...(query.from || query.to
        ? {
            startsAt: {
              ...(query.from
                ? { gte: new Date(query.from) }
                : {}),

              ...(query.to
                ? { lte: new Date(query.to) }
                : {}),
            },
          }
        : {}),
    };

    const range = {
      where,
      orderBy: { startsAt: 'asc' as const },
      skip: (page - 1) * pageSize,
      take: pageSize,
    };
    const meta = (total: number) => ({
      page,
      pageSize,
      total,
      totalPages: Math.max(1, Math.ceil(total / pageSize)),
    });

    // Recepción (ASSISTANT o rol no clínico, falla en cerrado): sin la relación clinicalProcess
    // (ni modalidad ni estado del proceso) y sin clinicalProcessId; solo hasClinicalProcess.
    if (isReceptionRole(actor.role)) {
      const [rows, total] = await Promise.all([
        this.prisma.session.findMany({ ...range, select: SESSION_RECEPTION_SELECT }),
        this.prisma.session.count({ where }),
      ]);
      return { data: rows.map(toReceptionSession), meta: meta(total) };
    }

    const [data, total] = await Promise.all([
      // Listado: solo metadatos (sin notes, internalSummary ni título del proceso).
      this.prisma.session.findMany({ ...range, select: SESSION_LIST_SELECT }),
      this.prisma.session.count({ where }),
    ]);

    return {
      // La proyección se aplica también a la respuesta (lista blanca) como defensa en
      // profundidad, por si una consulta futura trae la fila completa.
      data: data.map((row) => projectSelect<typeof row>(row, SESSION_LIST_SELECT)),
      meta: meta(total),
    };
  }

  async get(
    workspaceId: string,
    actor: AuthUser,
    id: string,
  ) {
    assertStaffRole(actor);

    // Roles no clínicos (ASSISTANT): solo metadatos de agenda, sin notes, internalSummary ni
    // nada del proceso clínico (ni título, ni modalidad, ni frecuencia, ni estado, ni su id: solo
    // hasClinicalProcess). Lista blanca también sobre la respuesta. Cubre las respuestas de
    // POST /sessions, PATCH /sessions/:id, reschedule y close, que reutilizan get().
    if (!isClinicalRole(actor)) {
      const summary = await this.prisma.session.findFirst({
        where: { id, workspaceId },
        select: SESSION_RECEPTION_SELECT,
      });
      if (!summary) {
        throw new NotFoundException('Sesión no encontrada');
      }
      return toReceptionSession(summary);
    }

    const session =
      await this.prisma.session.findFirst({
        where: {
          id,
          workspaceId,
        },

        include: {
          patient: {
            select: {
              id: true,
              firstName: true,
              lastName: true,
            },
          },

          therapist: {
            select: {
              id: true,
              firstName: true,
              lastName: true,
            },
          },

          // Sin consultationReason ni goals: eso es contenido clínico narrativo y NUNCA se
          // expone desde Sessions. Ese contenido solo se sirve desde GET /clinical-processes/:id.
          clinicalProcess: {
            select: {
              id: true,
              title: true,
              modality: true,
              frequency: true,
              status: true,
            },
          },
        },
      });

    if (!session) {
      throw new NotFoundException(
        'Sesión no encontrada',
      );
    }

    // Contenido clínico de la sesión: su autor (clínico, lo suyo aunque el proceso se cerrara) o
    // un clínico que trata al paciente (sin el resumen interno, que es nota interna del autor).
    const isAuthor = session.therapistId === actor.sub;
    const scope = await this.access.resolveScope(workspaceId, actor, session.patientId, 'session');
    if (scope && (isAuthor || readsWholeRecord(scope))) {
      const decrypted = decryptSession(session);
      if (isAuthor) return decrypted;
      const { internalSummary: _hidden, ...visible } = decrypted;
      return visible;
    }

    // Un THERAPIST no ve sesiones ajenas de pacientes que no trata (ni siquiera sus metadatos).
    if (actor.role === 'THERAPIST' && !isAuthor) {
      await this.access.auditDenied(workspaceId, actor, 'session', scope ? 'READ_ONLY' : 'NO_PROCESS', session.patientId);
      throw new ForbiddenException('No puedes acceder a la sesión de otro profesional');
    }

    // OWNER/ADMIN que no tratan al paciente (o autor que ya no es clínico): vista administrativa.
    return projectSelect<typeof session>(session, SESSION_ADMIN_DETAIL_SELECT);
  }

  async create(
    workspaceId: string,
    actor: AuthUser,
    dto: CreateSessionDto,
  ) {
    assertStaffRole(actor);
    assertCanWriteSessionNotes(actor, dto);
    const startsAt = new Date(dto.startsAt);
    const endsAt = new Date(dto.endsAt);

    this.assertValidRange(
      startsAt,
      endsAt,
    );

    const patient =
      await this.prisma.patient.findFirst({
        where: {
          id: dto.patientId,
          workspaceId,
        },
      });

    if (!patient) {
      throw new BadRequestException(
        'El paciente no pertenece a este workspace',
      );
    }

    if (patient.status === 'ARCHIVED') {
      throw new BadRequestException(
        'No se puede agendar a un paciente archivado; restáuralo antes',
      );
    }

    const clinicalProcess =
      await this.resolveClinicalProcess(
        workspaceId,
        dto.patientId,
        dto.clinicalProcessId,
      );

    const therapistId =
      await this.resolveTherapistId(
        workspaceId,
        actor,
        dto.therapistId ??
          clinicalProcess.therapistId,
      );

    if (
      therapistId !==
      clinicalProcess.therapistId
    ) {
      throw new BadRequestException(
        'El terapeuta de la sesión debe coincidir con el terapeuta responsable del proceso clínico',
      );
    }

    if (dto.notes !== undefined) {
      await this.assertCanWriteNotesFor(workspaceId, actor, therapistId, dto.patientId);
    }

    const session =
      await this.prisma.$transaction(
        async (tx) => {
          // Agenda del profesional serializada: el solape se comprueba y la cita se escribe con el
          // lock tomado (antes era una lectura previa sin bloqueo y dos altas podían colarse).
          await lockTherapistSchedule(tx, workspaceId, therapistId);
          await lockActiveProcess(tx, workspaceId, clinicalProcess.id);
          await assertSlotFree(tx, workspaceId, therapistId, startsAt, endsAt);

          const created =
            await tx.session.create({
              data: {
                workspaceId,
                patientId: dto.patientId,
                therapistId,
                clinicalProcessId:
                  clinicalProcess.id,
                startsAt,
                endsAt,
                type:
                  dto.type ??
                  SessionType.INDIVIDUAL,
                location:
                  dto.location?.trim() ||
                  undefined,
                videoCallUrl:
                  dto.videoCallUrl?.trim() ||
                  undefined,
                notes: encryptField(
                  dto.notes?.trim() ||
                    undefined,
                ),
              },
            });

          await tx.auditLog.create({
            data: {
              workspaceId,
              actorId: actor.sub,
              action: 'SESSION_CREATED',
              entityType: 'Session',
              entityId: created.id,

              metadata: {
                patientId: dto.patientId,
                therapistId,
                clinicalProcessId:
                  clinicalProcess.id,
                type:
                  dto.type ??
                  SessionType.INDIVIDUAL,
              },
            },
          });

          return created;
        },
      );

    return this.get(
      workspaceId,
      actor,
      session.id,
    );
  }

  /**
   * «Mover cita»: PATCH /sessions/:id/reschedule (y el heredado PATCH /sessions/:id, que además
   * admite notas). OWNER/ADMIN/ASSISTANT mueven cualquier cita del espacio; THERAPIST solo las suyas
   * (403 auditado). Todo en una transacción con la agenda del profesional bloqueada (el mismo lock
   * que el alta, la aprobación de solicitudes del portal y los bloqueos):
   *  - la cita debe seguir SCHEDULED y no haber empezado; la hora nueva, en el futuro;
   *  - el proceso sigue ACTIVO (fila bloqueada, serializa con su cierre);
   *  - las solicitudes del portal pendientes sobre ESTA cita (cambio o cancelación) se rechazan con
   *    "contacta con la consulta" (se referían a la hora antigua); el hueco que retenían se libera;
   *  - sin solape con otra cita no cancelada del profesional (400) ni con una solicitud pendiente
   *    de otro paciente (409). Las franjas y bloqueos de disponibilidad solo limitan el portal: desde
   *    la agenda se puede citar fuera de ellas, igual que al crear;
   *  - auditoría SESSION_RESCHEDULED con hora antigua y nueva, sin contenido clínico.
   * No se envía correo ni SMS: el paciente ve la hora nueva en su portal.
   */
  async reschedule(
    workspaceId: string,
    actor: AuthUser,
    id: string,
    dto: RescheduleSessionDto,
  ) {
    assertStaffRole(actor);
    assertCanWriteSessionNotes(actor, dto);

    // Solo metadatos (sin notas ni descifrado): basta para decidir permisos.
    const current = await this.prisma.session.findFirst({
      where: { id, workspaceId },
      select: { id: true, patientId: true, therapistId: true, clinicalProcessId: true, status: true, startsAt: true, endsAt: true },
    });
    if (!current) {
      throw rescheduleError(404, 'SESSION_NOT_FOUND', 'Sesión no encontrada');
    }
    if (actor.role === 'THERAPIST' && current.therapistId !== actor.sub) {
      await this.access.auditDenied(workspaceId, actor, 'session-reschedule', 'NOT_AUTHOR', current.patientId);
      throw rescheduleError(403, 'NOT_OWN_SESSION', 'No puedes modificar sesiones de otro profesional');
    }
    if (dto.notes !== undefined) {
      await this.assertCanWriteNotesFor(workspaceId, actor, current.therapistId, current.patientId);
    }

    const target = {
      startsAt: dto.startsAt ? new Date(dto.startsAt) : current.startsAt,
      endsAt: dto.endsAt ? new Date(dto.endsAt) : current.endsAt,
    };
    // Sin hora nueva (cuerpo vacío o solo notas en el PATCH heredado) no hay nada que mover: 400
    // NO_CHANGE y ni auditoría ni aviso. Las notas se editan con PATCH /sessions/:id/notes.
    if (!dto.startsAt && !dto.endsAt) {
      throw rescheduleError(400, 'NO_CHANGE', 'Indica la fecha y hora nuevas de la cita');
    }
    const now = new Date();
    assertRescheduleTarget(target, current, now);

    await this.prisma.$transaction(async (tx) => {
      await lockTherapistSchedule(tx, workspaceId, current.therapistId);

      // Relectura con el lock tomado: estado y hora de partida reales (la auditoría usa estos).
      const locked = await tx.session.findFirst({
        where: { id, workspaceId, therapistId: current.therapistId },
        select: { status: true, startsAt: true, endsAt: true },
      });
      if (!locked) {
        throw rescheduleError(404, 'SESSION_NOT_FOUND', 'Sesión no encontrada');
      }
      if (locked.status !== SessionStatus.SCHEDULED) {
        throw rescheduleError(409, 'SESSION_NOT_SCHEDULED', 'Solo se puede mover una cita que sigue programada');
      }
      if (locked.startsAt <= now) {
        throw rescheduleError(409, 'SESSION_ALREADY_STARTED', 'No se puede mover una cita que ya ha empezado o ha pasado');
      }
      if (locked.startsAt.getTime() === target.startsAt.getTime() && locked.endsAt.getTime() === target.endsAt.getTime()) {
        throw rescheduleError(400, 'NO_CHANGE', 'La cita ya está a esa hora');
      }

      await lockActiveProcess(tx, workspaceId, current.clinicalProcessId);

      const rejectedRequestIds = await rejectPendingRequestsOfSession(tx, workspaceId, id, actor.sub);
      await assertSlotFree(tx, workspaceId, current.therapistId, target.startsAt, target.endsAt, id);

      // Las notas SOLO se escriben si llegan en el dto (nunca se re-cifra lo leído). updateMany con
      // workspaceId y compare-and-set del estado: acotado al espacio y sin mover una cita cerrada.
      const { count } = await tx.session.updateMany({
        where: { id, workspaceId, status: SessionStatus.SCHEDULED },
        data: {
          startsAt: target.startsAt,
          endsAt: target.endsAt,
          ...(dto.notes !== undefined ? { notes: encryptField(dto.notes) } : {}),
        },
      });
      if (count === 0) {
        throw rescheduleError(409, 'SESSION_NOT_SCHEDULED', 'Solo se puede mover una cita que sigue programada');
      }

      await tx.auditLog.create({
        data: {
          workspaceId,
          actorId: actor.sub,
          action: 'SESSION_RESCHEDULED',
          entityType: 'Session',
          entityId: id,
          // Solo metadatos de agenda: nunca notas ni contenido clínico.
          metadata: {
            patientId: current.patientId,
            therapistId: current.therapistId,
            from: { startsAt: locked.startsAt.toISOString(), endsAt: locked.endsAt.toISOString() },
            to: { startsAt: target.startsAt.toISOString(), endsAt: target.endsAt.toISOString() },
            source: 'AGENDA',
            rejectedRequestIds,
            ...(dto.notes !== undefined ? { notesUpdated: true } : {}),
          },
        },
      });

      await notifyPatientOfReschedule(tx, { workspaceId, patientId: current.patientId, sessionId: id, startsAt: target.startsAt, endsAt: target.endsAt, now });
      // Si la mueve otra persona (recepción, OWNER, ADMIN), aviso en la app al profesional de la
      // cita. Si la mueve él mismo, no (notifyStaffOfAppointmentChange nunca avisa al autor).
      await notifyStaffOfAppointmentChange(tx, {
        workspaceId, patientId: current.patientId, actorId: actor.sub, recipients: [current.therapistId],
        dedupeBase: `appointment-change:session:${id}:rescheduled:${now.getTime()}`,
        meta: {
          change: 'RESCHEDULED_BY_STAFF', therapistId: current.therapistId, sessionId: id, requestId: null, requestType: null,
          from: slot(locked.startsAt, locked.endsAt), to: slot(target.startsAt, target.endsAt),
        },
      });
    });

    return this.get(
      workspaceId,
      actor,
      id,
    );
  }
  async updateNotes(
    workspaceId: string,
    actor: AuthUser,
    id: string,
    dto: UpdateSessionNotesDto,
  ) {
    assertStaffRole(actor);
    if (!isClinicalRole(actor)) {
      throw new ForbiddenException('No tienes permiso para registrar notas de sesión');
    }
    const session = await this.get(
      workspaceId,
      actor,
      id,
    );

    await this.assertCanWriteNotesFor(workspaceId, actor, session.therapistId, session.patientId);

    if (
      dto.notes === undefined &&
      dto.internalSummary === undefined
    ) {
      throw new BadRequestException(
        'Debes indicar al menos un campo para actualizar',
      );
    }

    // updateMany con workspaceId: la escritura nunca va solo por id.
    const { count: notesCount } =
      await this.prisma.session.updateMany({
        where: {
          id,
          workspaceId,
        },

        data: {
          ...(dto.notes !== undefined
            ? {
                notes: encryptField(
                  dto.notes.trim() || null,
                ),
              }
            : {}),

          ...(dto.internalSummary !== undefined
            ? {
                internalSummary: encryptField(
                  dto.internalSummary.trim() || null,
                ),
              }
            : {}),
        },
      });

    if (notesCount === 0) {
      throw new NotFoundException('Sesión no encontrada');
    }

    await this.prisma.auditLog.create({
      data: {
        workspaceId,
        actorId: actor.sub,
        action: 'SESSION_NOTES_UPDATED',
        entityType: 'Session',
        entityId: id,

        metadata: {
          notesUpdated:
            dto.notes !== undefined,
          internalSummaryUpdated:
            dto.internalSummary !== undefined,
        },
      },
    });

    return this.get(
      workspaceId,
      actor,
      id,
    );
  }
  async close(
    workspaceId: string,
    actor: AuthUser,
    id: string,
    target: ClosingStatus,
  ) {
    const session = await this.get(
      workspaceId,
      actor,
      id,
    );

    this.assertCanManage(
      actor,
      session.therapistId,
    );

    if (
      session.status !==
      SessionStatus.SCHEDULED
    ) {
      throw new BadRequestException(
        'La sesión ya está cerrada',
      );
    }

    // Cambio de estado, auditoría y avisos en una sola transacción. updateMany con workspaceId y
    // compare-and-set del estado: nunca solo por id.
    const cancelling = target === SessionStatus.CANCELLED;
    await this.prisma.$transaction(async (tx) => {
      // Cancelar libera agenda y cierra solicitudes del portal: mismo lock que mover, aprobar o pedir
      // desde el portal. La hora se relee con el lock: es la que se le dice al paciente.
      let slotNow = { startsAt: session.startsAt, endsAt: session.endsAt };
      if (cancelling) {
        await lockTherapistSchedule(tx, workspaceId, session.therapistId);
        const locked = await tx.session.findFirst({
          where: { id, workspaceId, therapistId: session.therapistId },
          select: { startsAt: true, endsAt: true },
        });
        if (!locked) throw new ConflictException('La cita ha cambiado mientras se cancelaba; recarga e inténtalo de nuevo');
        slotNow = { startsAt: locked.startsAt, endsAt: locked.endsAt };
      }
      const { count: closedCount } = await tx.session.updateMany({
        where: { id, workspaceId, status: SessionStatus.SCHEDULED },
        data: { status: target },
      });
      if (closedCount === 0) {
        throw new BadRequestException('La sesión ya está cerrada');
      }
      const now = new Date();
      // Aviso en el portal solo si la cita no había empezado. Nunca correo ni SMS.
      const patientPortalNotice = cancelling && slotNow.startsAt > now;
      const closedRequestIds = cancelling ? await closePendingRequestsOfCancelledSession(tx, workspaceId, id, actor.sub) : [];
      await tx.auditLog.create({
        data: {
          workspaceId, actorId: actor.sub, action: 'SESSION_STATUS_CHANGED', entityType: 'Session', entityId: id,
          metadata: { from: SessionStatus.SCHEDULED, to: target, ...(cancelling ? { patientPortalNotice, closedRequestIds } : {}) },
        },
      });
      if (patientPortalNotice) {
        await notifyPatientOfCancellation(tx, { workspaceId, patientId: session.patientId, sessionId: id, startsAt: slotNow.startsAt, now });
      }
      // Cancelación hecha por otra persona (recepción, OWNER, ADMIN): aviso en la app al profesional.
      if (cancelling) {
        await notifyStaffOfAppointmentChange(tx, {
          workspaceId, patientId: session.patientId, actorId: actor.sub, recipients: [session.therapistId],
          dedupeBase: `appointment-change:session:${id}:cancelled`,
          meta: {
            change: 'CANCELLED_BY_STAFF', therapistId: session.therapistId, sessionId: id, requestId: null, requestType: null,
            from: slot(slotNow.startsAt, slotNow.endsAt), to: null,
          },
        });
      }
    });

    return this.get(
      workspaceId,
      actor,
      id,
    );
  }

  private async resolveClinicalProcess(
    workspaceId: string,
    patientId: string,
    requestedProcessId?: string,
  ) {
    if (requestedProcessId) {
      const clinicalProcess =
        await this.prisma.clinicalProcess.findFirst({
          where: {
            id: requestedProcessId,
            workspaceId,
            patientId,
          },
        });

      if (!clinicalProcess) {
        throw new BadRequestException(
          'El proceso clínico indicado no pertenece al paciente',
        );
      }

      if (
        clinicalProcess.status !==
        'ACTIVE'
      ) {
        throw new BadRequestException(
          'Solo se pueden crear sesiones dentro de un proceso clínico activo',
        );
      }

      return clinicalProcess;
    }

    const activeProcesses =
      await this.prisma.clinicalProcess.findMany({
        where: {
          workspaceId,
          patientId,
          status: 'ACTIVE',
        },

        orderBy: {
          updatedAt: 'desc',
        },

        take: 2,
      });

    if (
      activeProcesses.length === 0
    ) {
      throw new BadRequestException(
        'El paciente no tiene ningún proceso clínico activo. Abre un proceso antes de programar la sesión.',
      );
    }

    if (
      activeProcesses.length > 1
    ) {
      throw new BadRequestException(
        'El paciente tiene varios procesos clínicos activos. Debes indicar a cuál pertenece la sesión.',
      );
    }

    return activeProcesses[0];
  }

  private assertValidRange(
    startsAt: Date,
    endsAt: Date,
  ) {
    if (
      Number.isNaN(
        startsAt.getTime(),
      ) ||
      Number.isNaN(
        endsAt.getTime(),
      )
    ) {
      throw new BadRequestException(
        'Fechas de sesión no válidas',
      );
    }

    if (
      endsAt <= startsAt
    ) {
      throw new BadRequestException(
        'endsAt debe ser posterior a startsAt',
      );
    }
  }

  private async resolveTherapistId(
    workspaceId: string,
    actor: AuthUser,
    requestedTherapistId?: string,
  ) {
    if (
      actor.role === 'THERAPIST'
    ) {
      if (
        requestedTherapistId &&
        requestedTherapistId !==
          actor.sub
      ) {
        throw new ForbiddenException(
          'Un terapeuta solo puede agendarse sesiones a sí mismo',
        );
      }

      return actor.sub;
    }

    if (!requestedTherapistId) {
      throw new BadRequestException(
        'therapistId es obligatorio para agendar en nombre de un profesional',
      );
    }

    const membership =
      await this.prisma.workspaceMember.findFirst({
        where: {
          userId:
            requestedTherapistId,
          workspaceId,
          status: 'ACTIVE',
        },
      });

    if (
      !membership ||
      !THERAPIST_CAPABLE_ROLES.includes(
        membership.role,
      )
    ) {
      throw new BadRequestException(
        'El profesional indicado no pertenece a este workspace o no puede dar sesiones',
      );
    }

    return requestedTherapistId;
  }

  private assertCanManage(
    actor: AuthUser,
    therapistId: string,
  ) {
    if (
      actor.role ===
        'THERAPIST' &&
      actor.sub !== therapistId
    ) {
      throw new ForbiddenException(
        'No puedes modificar sesiones de otro profesional',
      );
    }
  }
}
