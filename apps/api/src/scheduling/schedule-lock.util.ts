import { Prisma } from '@prisma/client';

/**
 * Serialización de la agenda por profesional (y de las solicitudes por paciente) con advisory
 * locks de transacción de PostgreSQL: se liberan solos en el commit o en el rollback.
 *
 * Todo lo que crea o mueve ocupación de la agenda de un profesional (alta o reprogramación desde
 * la agenda, solicitud del portal, aprobación, bloqueo) toma este lock ANTES de comprobar solapes
 * y escribir, en la misma transacción. Así la comprobación y la escritura son atómicas.
 *
 * Orden fijo para evitar interbloqueos: primero el del paciente (si hace falta), después el del
 * profesional.
 */
async function advisoryLock(tx: Prisma.TransactionClient, key: string) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
}

export function lockTherapistSchedule(tx: Prisma.TransactionClient, workspaceId: string, therapistId: string) {
  return advisoryLock(tx, `schedule:${workspaceId}:${therapistId}`);
}

export function lockPatientBooking(tx: Prisma.TransactionClient, workspaceId: string, patientId: string) {
  return advisoryLock(tx, `booking:${workspaceId}:${patientId}`);
}

export type ScheduleConflict = 'SESSION' | 'REQUEST' | 'BLOCK';

/** Citas que ocupan agenda: todas menos las canceladas. */
const occupyingSessions = (workspaceId: string, therapistId: string) =>
  ({ workspaceId, therapistId, status: { not: 'CANCELLED' } }) satisfies Prisma.SessionWhereInput;

/** Solicitudes del portal que retienen hueco: pendientes, sin caducar y con hora propia. */
const holdingRequests = (workspaceId: string, therapistId: string, now: Date) =>
  ({ workspaceId, therapistId, status: 'PENDING', type: { in: ['NEW', 'RESCHEDULE'] }, expiresAt: { gt: now } }) satisfies Prisma.AppointmentRequestWhereInput;

/**
 * Primer motivo por el que [startsAt, endsAt) no está libre en la agenda del profesional, o null.
 * Llamar SIEMPRE con el lock del profesional tomado en la misma transacción.
 */
export async function findScheduleConflict(
  tx: Prisma.TransactionClient,
  params: {
    workspaceId: string;
    therapistId: string;
    startsAt: Date;
    endsAt: Date;
    excludeSessionId?: string;
    excludeRequestId?: string;
    includeBlocks: boolean;
    /** Por defecto true. Al aprobar se pasa false: manda la agenda real (citas y bloqueos), y una
     * pendiente que se solape caerá por conflicto con la cita cuando se intente aprobar. */
    includeRequests?: boolean;
    now?: Date;
  },
): Promise<ScheduleConflict | null> {
  const { workspaceId, therapistId, startsAt, endsAt } = params;
  const overlap = { startsAt: { lt: endsAt }, endsAt: { gt: startsAt } };

  const session = await tx.session.findFirst({
    where: {
      ...occupyingSessions(workspaceId, therapistId),
      ...(params.excludeSessionId ? { id: { not: params.excludeSessionId } } : {}),
      ...overlap,
    },
    select: { id: true },
  });
  if (session) return 'SESSION';

  const request = params.includeRequests === false ? null : await tx.appointmentRequest.findFirst({
    where: {
      ...holdingRequests(workspaceId, therapistId, params.now ?? new Date()),
      ...(params.excludeRequestId ? { id: { not: params.excludeRequestId } } : {}),
      ...overlap,
    },
    select: { id: true },
  });
  if (request) return 'REQUEST';

  if (params.includeBlocks) {
    const block = await tx.availabilityBlock.findFirst({ where: { workspaceId, therapistId, ...overlap }, select: { id: true } });
    if (block) return 'BLOCK';
  }
  return null;
}

/** Tramo ocupado. `sessionId`: la cita que ocupa, o la cita sobre la que se pidió el cambio. */
export type BusySlot = { startsAt: Date; endsAt: Date; reason: 'SESSION' | 'REQUEST'; sessionId: string | null };

/**
 * Tramos ocupados de la agenda del profesional en [from, to), con las mismas reglas que
 * findScheduleConflict sin bloqueos de disponibilidad. Para comprobar muchas fechas de una vez (citas
 * periódicas). Para escribir, llamar con el lock del profesional tomado; sin él solo sirve de vista previa.
 * Solo horas e ids: nada del paciente ni del proceso.
 */
export async function loadBusySlots(
  db: Pick<Prisma.TransactionClient, 'session' | 'appointmentRequest'>,
  params: { workspaceId: string; therapistId: string; from: Date; to: Date; now: Date },
): Promise<BusySlot[]> {
  const { workspaceId, therapistId, from, to, now } = params;
  const overlap = { startsAt: { lt: to }, endsAt: { gt: from } };
  const sessions = await db.session.findMany({
    where: { ...occupyingSessions(workspaceId, therapistId), ...overlap },
    select: { id: true, startsAt: true, endsAt: true },
  });
  const requests = await db.appointmentRequest.findMany({
    where: { ...holdingRequests(workspaceId, therapistId, now), ...overlap },
    select: { sessionId: true, startsAt: true, endsAt: true },
  });
  return [
    ...sessions.map((s) => ({ startsAt: s.startsAt, endsAt: s.endsAt, reason: 'SESSION' as const, sessionId: s.id })),
    ...requests.flatMap((r) => (r.startsAt && r.endsAt ? [{ startsAt: r.startsAt, endsAt: r.endsAt, reason: 'REQUEST' as const, sessionId: r.sessionId }] : [])),
  ];
}
