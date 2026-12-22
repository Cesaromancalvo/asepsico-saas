import { randomUUID } from 'node:crypto';
import { Injectable, Optional } from '@nestjs/common';
import { Prisma, SessionStatus, SessionType } from '@prisma/client';
import { assertStaffRole } from '../common/auth/assert-staff-role';
import { AuthUser } from '../common/decorators/current-user.decorator';
import { ClinicalAccessService } from '../clinical-access/clinical-access.service';
import { PrismaService } from '../database/prisma.service';
import { notifyStaffOfAppointmentChange, slot } from '../notifications/appointment-change-notice.util';
import { notifyPatientOfBulkCancellation } from '../notifications/patient-cancellation-notice.util';
import { closePendingRequestsOfCancelledSession, rejectPendingRequestsOfMovedSeries } from '../scheduling/appointment-request-lifecycle.util';
import { BusySlot, loadBusySlots, lockTherapistSchedule } from '../scheduling/schedule-lock.util';
import { DEFAULT_TIME_ZONE, isValidTimeZone } from '../scheduling/time-zone.util';
import { CreateSessionSeriesDto, RescheduleSessionSeriesDto } from './dto/session-series.dto';
import { lockActiveProcess, resolveBookingTarget } from './session-booking.util';
import { assertRescheduleTarget, assertSessionRange, notifyPatientOfSeriesReschedule, rescheduleError } from './session-reschedule.util';
import { assertSeriesHorizon, conflictOf, moveConflicts, SeriesConflictReason, SeriesDate, seriesDates, seriesError, SeriesKeptReason, shiftedDate } from './session-series.util';

type Tx = Prisma.TransactionClient;
type Db = Pick<Tx, 'session' | 'appointmentRequest' | 'workspace'>;

/** Solo metadatos de agenda: nunca notas ni resumen interno. */
const MEMBER_SELECT = {
  id: true, patientId: true, therapistId: true, clinicalProcessId: true, status: true,
  startsAt: true, endsAt: true, seriesId: true, seriesSlotAt: true, updatedAt: true,
} as const satisfies Prisma.SessionSelect;
type Member = Prisma.SessionGetPayload<{ select: typeof MEMBER_SELECT }>;
type Anchor = Member & { seriesId: string };

/** Hasta 26 citas fila a fila con el lock de la agenda tomado: margen sobre los 5 s por defecto. */
const TX_OPTIONS = { maxWait: 10_000, timeout: 20_000 };

const slotView = (row: { id: string; startsAt: Date; endsAt: Date }) => ({ id: row.id, startsAt: row.startsAt, endsAt: row.endsAt });
const kept = (row: Member, reason: SeriesKeptReason) => ({ ...slotView(row), reason });
const byStart = (a: { startsAt: Date }, b: { startsAt: Date }) => a.startsAt.getTime() - b.startsAt.getTime();
const slotOf = (row: Member) => row.seriesSlotAt ?? row.startsAt;
/** Sigue la pauta de la serie: nadie la ha movido por separado. */
const onPattern = (row: Member) => row.seriesSlotAt?.getTime() === row.startsAt.getTime();
const range = (s: { startsAt: Date; endsAt: Date }) => ({ startsAt: s.startsAt.toISOString(), endsAt: s.endsAt.toISOString() });

/**
 * Citas periódicas. Cada cita de la serie es una Session normal con `seriesId`: «solo esta» son los
 * endpoints de siempre (SessionsService.reschedule y close); aquí, el alta y «esta y las siguientes».
 *
 * Mismas reglas que una cita suelta: paciente no archivado, proceso ACTIVO (salvo cancelar), lock de la
 * agenda del profesional, choques comprobados dentro de la transacción, THERAPIST solo lo suyo. «Esta y
 * las siguientes» solo toca citas programadas y futuras de ese profesional. Que una cita tenga nota no
 * cambia nada, ni en el resultado ni en la respuesta: si cambiara, recepción podría deducirlo. Las notas
 * no se leen ni se escriben aquí.
 *
 * Auditoría: una entrada por operación (entityType SessionSeries) y, al mover o cancelar, otra por cita
 * (entityType Session, con seriesId) para poder buscarla por su id. Un solo aviso por operación. Las
 * respuestas solo llevan ids y horas.
 */
@Injectable()
export class SessionSeriesService {
  private readonly access: ClinicalAccessService;

  constructor(private readonly prisma: PrismaService, @Optional() access?: ClinicalAccessService) {
    this.access = access ?? new ClinicalAccessService(prisma);
  }

  /** Fechas previstas con sus choques. Orientativa: el alta vuelve a comprobarlo todo. */
  async preview(workspaceId: string, actor: AuthUser, dto: CreateSessionSeriesDto) {
    const { therapistId, timeZone, dates } = await this.prepare(workspaceId, actor, dto);
    const checked = await this.checkDates(this.prisma, workspaceId, therapistId, dates, new Date());
    return { timeZone, total: checked.length, available: checked.filter((d) => !d.conflict).length, dates: checked };
  }

  async create(workspaceId: string, actor: AuthUser, dto: CreateSessionSeriesDto) {
    const { therapistId, clinicalProcessId, timeZone, dates } = await this.prepare(workspaceId, actor, dto);
    const seriesId = randomUUID();
    const type = dto.type ?? SessionType.INDIVIDUAL;

    return this.prisma.$transaction(async (tx) => {
      await lockTherapistSchedule(tx, workspaceId, therapistId);
      await lockActiveProcess(tx, workspaceId, clinicalProcessId);
      const checked = await this.checkDates(tx, workspaceId, therapistId, dates, new Date());
      const skipped = checked.filter((d) => d.conflict);
      const free = checked.flatMap((d) => (!d.conflict && d.startsAt && d.endsAt ? [{ startsAt: d.startsAt, endsAt: d.endsAt }] : []));
      if (!free.length) {
        throw seriesError(409, 'NO_DATES_AVAILABLE', 'Ninguna de las fechas está libre: no se ha creado ninguna cita', { skipped });
      }

      const created = (await tx.session.createManyAndReturn({
        data: free.map(({ startsAt, endsAt }) => ({
          workspaceId, patientId: dto.patientId, therapistId, clinicalProcessId, startsAt, endsAt, type,
          location: dto.location?.trim() || undefined,
          videoCallUrl: dto.videoCallUrl?.trim() || undefined,
          seriesId, seriesSlotAt: startsAt,
        })),
        select: { id: true, startsAt: true, endsAt: true },
      })).sort(byStart);

      await tx.auditLog.create({
        data: {
          workspaceId, actorId: actor.sub, action: 'SESSION_SERIES_CREATED', entityType: 'SessionSeries', entityId: seriesId,
          metadata: {
            patientId: dto.patientId, therapistId, clinicalProcessId, type, frequency: dto.recurrence.frequency,
            requested: dates.length, created: created.length, skipped: skipped.length,
            sessionIds: created.map((s) => s.id), firstStartsAt: created[0].startsAt.toISOString(), lastStartsAt: created[created.length - 1].startsAt.toISOString(),
          },
        },
      });
      return { seriesId, timeZone, requested: dates.length, created, skipped };
    }, TX_OPTIONS);
  }

  /** A cuántas citas afectaría «esta y las siguientes», para confirmarlo antes. */
  async scope(workspaceId: string, actor: AuthUser, id: string) {
    const anchor = await this.anchorFor(workspaceId, actor, id);
    const now = new Date();
    const rows = await this.upcoming(this.prisma, workspaceId, anchor, now);
    const changeable = anchor.status === SessionStatus.SCHEDULED && anchor.startsAt > now;
    const summary = (change: Member[]) => {
      const all = changeable ? [anchor, ...change] : [];
      return { count: all.length, lastStartsAt: all.length ? all.reduce((a, b) => (b.startsAt > a.startsAt ? b : a)).startsAt : null };
    };
    const move = this.toMove(rows, anchor);
    return { seriesId: anchor.seriesId, changeable, cancel: summary(this.toCancel(rows, anchor)), move: { ...summary(move.change), kept: changeable ? move.keep : [] } };
  }

  async cancel(workspaceId: string, actor: AuthUser, id: string) {
    const before = await this.anchorFor(workspaceId, actor, id);
    return this.prisma.$transaction(async (tx) => {
      await lockTherapistSchedule(tx, workspaceId, before.therapistId);
      const now = new Date();
      const { anchor, rows } = await this.lockedAnchor(tx, workspaceId, before, now, 'cancelar');
      const cancelled = [anchor, ...this.toCancel(rows, anchor)];
      const ids = cancelled.map((s) => s.id);

      const { count } = await tx.session.updateMany({
        where: { workspaceId, id: { in: ids }, therapistId: anchor.therapistId, status: SessionStatus.SCHEDULED, startsAt: { gt: now } },
        data: { status: SessionStatus.CANCELLED },
      });
      if (count !== ids.length) throw this.changed();
      const closedRequestIds = await closePendingRequestsOfCancelledSession(tx, workspaceId, ids, actor.sub);

      await tx.auditLog.create({
        data: {
          workspaceId, actorId: actor.sub, action: 'SESSION_SERIES_CANCELLED', entityType: 'SessionSeries', entityId: anchor.seriesId,
          metadata: {
            patientId: anchor.patientId, therapistId: anchor.therapistId, fromSessionId: anchor.id, cancelled: ids.length,
            sessionIds: ids, closedRequestIds, patientPortalNotice: true,
          },
        },
      });
      await tx.auditLog.createMany({
        data: cancelled.map((s) => ({
          workspaceId, actorId: actor.sub, action: 'SESSION_CANCELLED_IN_SERIES', entityType: 'Session', entityId: s.id,
          metadata: { patientId: anchor.patientId, therapistId: anchor.therapistId, seriesId: anchor.seriesId, from: SessionStatus.SCHEDULED, to: SessionStatus.CANCELLED, startsAt: s.startsAt.toISOString() },
        })),
      });
      await notifyPatientOfBulkCancellation(tx, { workspaceId, patientId: anchor.patientId, sessionIds: ids, newRequestRejected: false, now });
      await notifyStaffOfAppointmentChange(tx, {
        workspaceId, patientId: anchor.patientId, actorId: actor.sub, recipients: [anchor.therapistId],
        dedupeBase: `appointment-change:session:${anchor.id}:cancelled`,
        meta: {
          change: 'CANCELLED_BY_STAFF', therapistId: anchor.therapistId, sessionId: anchor.id, requestId: null, requestType: null,
          from: slot(anchor.startsAt, anchor.endsAt), to: null, ...(ids.length > 1 ? { seriesCount: ids.length } : {}),
        },
      });
      return { seriesId: anchor.seriesId, cancelled: cancelled.map(slotView) };
    }, TX_OPTIONS);
  }

  async reschedule(workspaceId: string, actor: AuthUser, id: string, dto: RescheduleSessionSeriesDto) {
    const before = await this.anchorFor(workspaceId, actor, id);
    const target = { startsAt: new Date(dto.startsAt), endsAt: new Date(dto.endsAt) };
    const timeZone = await this.timeZone(workspaceId);

    return this.prisma.$transaction(async (tx) => {
      await lockTherapistSchedule(tx, workspaceId, before.therapistId);
      const now = new Date();
      const { anchor, rows } = await this.lockedAnchor(tx, workspaceId, before, now, 'mover');
      assertRescheduleTarget(target, anchor, now);
      assertSeriesHorizon(target.startsAt, now, 'No se puede mover una cita a más de dos años vista');
      await lockActiveProcess(tx, workspaceId, anchor.clinicalProcessId);

      // Hora nueva de cada posterior: mismos días de desplazamiento y misma hora local que esta. Cada una
      // conserva su duración salvo que se cambie la de esta.
      const { change, keep, later } = this.toMove(rows, anchor);
      const duration = target.endsAt.getTime() - target.startsAt.getTime();
      const sameDuration = duration === anchor.endsAt.getTime() - anchor.startsAt.getTime();
      const dates = new Map<string, SeriesDate>(later.map((row) => [
        row.id,
        shiftedDate(slotOf(row), slotOf(anchor), target.startsAt, sameDuration ? row.endsAt.getTime() - row.startsAt.getTime() : duration, timeZone),
      ]));
      const anchorDate = shiftedDate(slotOf(anchor), slotOf(anchor), target.startsAt, duration, timeZone);
      const targets = new Map([[anchor.id, anchorDate], ...change.map((row) => [row.id, dates.get(row.id)!] as const)]);
      const conflicts = moveConflicts(targets, await this.busyAround(tx, workspaceId, anchor.therapistId, [...targets.values()], now));

      const anchorConflict = conflicts.get(anchor.id);
      if (anchorConflict === 'SLOT_NOT_AVAILABLE') {
        throw rescheduleError(409, 'SLOT_NOT_AVAILABLE', 'Hay una solicitud de cita pendiente en ese horario: apruébala o recházala antes');
      }
      if (anchorConflict) throw rescheduleError(400, 'SESSION_OVERLAP', 'El profesional ya tiene una sesión en ese horario');
      const clashing = change.filter((row) => conflicts.has(row.id));
      if (clashing.length && !dto.skipConflicts) {
        throw seriesError(409, 'SERIES_CONFLICTS', 'Algunas de las citas siguientes no caben en el nuevo horario: no se ha movido ninguna', {
          movable: targets.size - clashing.length,
          conflicts: clashing.map((row) => ({ sessionId: row.id, current: { startsAt: row.startsAt, endsAt: row.endsAt }, target: { ...dates.get(row.id)!, conflict: conflicts.get(row.id)! } })),
        });
      }

      const moved = [anchor, ...change.filter((row) => !conflicts.has(row.id))].map((row) => {
        const date = targets.get(row.id)!;
        return { row, startsAt: date.startsAt!, endsAt: date.endsAt! };
      });
      const movedIds = moved.map((m) => m.row.id);
      const rejectedRequestIds = await rejectPendingRequestsOfMovedSeries(tx, workspaceId, movedIds, actor.sub);
      for (const { row, startsAt, endsAt } of moved) {
        const { count } = await tx.session.updateMany({
          where: { id: row.id, workspaceId, therapistId: anchor.therapistId, status: SessionStatus.SCHEDULED, startsAt: row.startsAt, endsAt: row.endsAt },
          data: { startsAt, endsAt, seriesSlotAt: startsAt },
        });
        if (count !== 1) throw this.changed();
      }
      // Las que se quedan donde estaban solo actualizan la hora de pauta (dato interno, ni hora ni estado):
      // así quedan fuera de la pauta nueva y otro movimiento en bloque no las arrastra descolocadas.
      // Conservan su updatedAt: para quien las mira, no han cambiado.
      const slotOnly = later.filter((r) => !movedIds.includes(r.id));
      for (const row of slotOnly) {
        await tx.session.updateMany({
          where: { id: row.id, workspaceId, therapistId: anchor.therapistId, status: SessionStatus.SCHEDULED, startsAt: { gt: now } },
          data: { seriesSlotAt: dates.get(row.id)!.startsAt, updatedAt: row.updatedAt },
        });
      }

      const notMoved = [...keep, ...clashing.map((row) => kept(row, conflicts.get(row.id)!))].sort(byStart);
      await tx.auditLog.create({
        data: {
          workspaceId, actorId: actor.sub, action: 'SESSION_SERIES_RESCHEDULED', entityType: 'SessionSeries', entityId: anchor.seriesId,
          metadata: {
            patientId: anchor.patientId, therapistId: anchor.therapistId, fromSessionId: anchor.id, moved: moved.length, notMoved: notMoved.length,
            sessionIds: movedIds, slotOnlySessionIds: slotOnly.map((r) => r.id), rejectedRequestIds, source: 'AGENDA',
          },
        },
      });
      await tx.auditLog.createMany({
        data: moved.map(({ row, startsAt, endsAt }) => ({
          workspaceId, actorId: actor.sub, action: 'SESSION_RESCHEDULED_IN_SERIES', entityType: 'Session', entityId: row.id,
          metadata: { patientId: anchor.patientId, therapistId: anchor.therapistId, seriesId: anchor.seriesId, from: range(row), to: range({ startsAt, endsAt }), source: 'AGENDA' },
        })),
      });
      await notifyPatientOfSeriesReschedule(tx, {
        workspaceId, patientId: anchor.patientId, seriesId: anchor.seriesId, startsAt: moved.map((m) => m.startsAt), requestRejected: rejectedRequestIds.length > 0, timeZone, now,
      });
      await notifyStaffOfAppointmentChange(tx, {
        workspaceId, patientId: anchor.patientId, actorId: actor.sub, recipients: [anchor.therapistId],
        dedupeBase: `appointment-change:session:${anchor.id}:rescheduled:${now.getTime()}`,
        meta: {
          change: 'RESCHEDULED_BY_STAFF', therapistId: anchor.therapistId, sessionId: anchor.id, requestId: null, requestType: null,
          from: slot(anchor.startsAt, anchor.endsAt), to: slot(target.startsAt, target.endsAt), ...(moved.length > 1 ? { seriesCount: moved.length } : {}),
        },
      });
      return { seriesId: anchor.seriesId, moved: moved.map(({ row, startsAt, endsAt }) => ({ id: row.id, startsAt, endsAt })), notMoved };
    }, TX_OPTIONS);
  }

  // ---------------------------------------------------------------------------------------

  /** Validaciones comunes de la vista previa y el alta, idénticas a las de una cita suelta. */
  private async prepare(workspaceId: string, actor: AuthUser, dto: CreateSessionSeriesDto) {
    assertStaffRole(actor);
    const first = { startsAt: new Date(dto.startsAt), endsAt: new Date(dto.endsAt) };
    assertSessionRange(first);
    const now = new Date();
    if (first.startsAt <= now) throw rescheduleError(400, 'START_IN_PAST', 'La primera cita de la serie debe ser futura');
    assertSeriesHorizon(first.startsAt, now, 'La primera cita de la serie no puede ser a más de dos años vista');
    const { clinicalProcess, therapistId } = await resolveBookingTarget(this.prisma, workspaceId, actor, dto);
    const timeZone = await this.timeZone(workspaceId);
    return { therapistId, clinicalProcessId: clinicalProcess.id, timeZone, dates: seriesDates(first, dto.recurrence, timeZone) };
  }

  private async timeZone(workspaceId: string): Promise<string> {
    const workspace = await this.prisma.workspace.findFirst({ where: { id: workspaceId }, select: { timeZone: true } });
    return isValidTimeZone(workspace?.timeZone) ? workspace!.timeZone : DEFAULT_TIME_ZONE;
  }

  private async busyAround(db: Db, workspaceId: string, therapistId: string, dates: SeriesDate[], now: Date): Promise<BusySlot[]> {
    const starts = dates.flatMap((d) => (d.startsAt ? [d.startsAt.getTime()] : []));
    const ends = dates.flatMap((d) => (d.endsAt ? [d.endsAt.getTime()] : []));
    if (!starts.length) return [];
    return loadBusySlots(db, { workspaceId, therapistId, from: new Date(Math.min(...starts)), to: new Date(Math.max(...ends)), now });
  }

  private async checkDates(db: Db, workspaceId: string, therapistId: string, dates: SeriesDate[], now: Date): Promise<(SeriesDate & { conflict: SeriesConflictReason | null })[]> {
    const busy = await this.busyAround(db, workspaceId, therapistId, dates, now);
    return dates.map((date) => ({ ...date, conflict: conflictOf(date, busy) }));
  }

  /** Cita elegida: existe en el espacio, el actor puede gestionarla (como en «Mover cita») y es de una serie. */
  private async anchorFor(workspaceId: string, actor: AuthUser, id: string): Promise<Anchor> {
    assertStaffRole(actor);
    const row = await this.prisma.session.findFirst({ where: { id, workspaceId }, select: MEMBER_SELECT });
    if (!row) throw rescheduleError(404, 'SESSION_NOT_FOUND', 'Sesión no encontrada');
    if (actor.role === 'THERAPIST' && row.therapistId !== actor.sub) {
      await this.access.auditDenied(workspaceId, actor, 'session-series', 'NOT_AUTHOR', row.patientId);
      throw rescheduleError(403, 'NOT_OWN_SESSION', 'No puedes modificar sesiones de otro profesional');
    }
    if (!row.seriesId) throw seriesError(400, 'NOT_IN_SERIES', 'Esta cita no forma parte de una serie');
    return row as Anchor;
  }

  /** Citas programadas y futuras de la serie: misma persona, mismo profesional y mismo proceso que la elegida. */
  private async upcoming(db: Db, workspaceId: string, anchor: Anchor, now: Date) {
    const where = {
      workspaceId, seriesId: anchor.seriesId, patientId: anchor.patientId, therapistId: anchor.therapistId,
      clinicalProcessId: anchor.clinicalProcessId, status: SessionStatus.SCHEDULED, startsAt: { gt: now },
    } satisfies Prisma.SessionWhereInput;
    return db.session.findMany({ where, orderBy: { startsAt: 'asc' }, select: MEMBER_SELECT });
  }

  /** Relectura con el lock tomado: la cita elegida sigue programada y es futura. */
  private async lockedAnchor(tx: Tx, workspaceId: string, before: Anchor, now: Date, verb: 'mover' | 'cancelar') {
    const current = await tx.session.findFirst({ where: { id: before.id, workspaceId, therapistId: before.therapistId, seriesId: before.seriesId }, select: MEMBER_SELECT });
    if (!current) throw this.changed();
    if (current.status !== SessionStatus.SCHEDULED) throw rescheduleError(409, 'SESSION_NOT_SCHEDULED', `Solo se puede ${verb} una cita que sigue programada`);
    if (current.startsAt <= now) throw rescheduleError(409, 'SESSION_ALREADY_STARTED', `No se puede ${verb} una cita que ya ha empezado o ha pasado`);
    const anchor = current as Anchor;
    return { anchor, rows: await this.upcoming(tx, workspaceId, anchor, now) };
  }

  /** Cancelar: las que empiezan después de esta, también las movidas por separado. */
  private toCancel(rows: Member[], anchor: Anchor) {
    return rows.filter((row) => row.id !== anchor.id && row.startsAt > anchor.startsAt);
  }

  /** Mover: las posteriores según la pauta. Una movida antes por separado conserva su hora. */
  private toMove(rows: Member[], anchor: Anchor) {
    const later = rows.filter((row) => row.id !== anchor.id && slotOf(row) > slotOf(anchor));
    const change = later.filter(onPattern);
    const keep = later.filter((row) => !onPattern(row)).map((row) => kept(row, 'MOVED_SEPARATELY'));
    return { later, change, keep };
  }

  private changed() {
    return seriesError(409, 'SERIES_CHANGED', 'Las citas han cambiado mientras se guardaba: no se ha aplicado nada. Recarga e inténtalo de nuevo');
  }
}
