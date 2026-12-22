import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { AuthUser } from '../common/decorators/current-user.decorator';
import { rescheduleError } from './session-reschedule.util';

/**
 * Reglas para agendar compartidas por la cita suelta (SessionsService.create) y la serie
 * (SessionSeriesService): mismo paciente, mismo proceso ACTIVO y mismo profesional permitido.
 */

const THERAPIST_CAPABLE_ROLES = [
  'OWNER',
  'ADMIN',
  'THERAPIST',
];

/**
 * Dentro de la transacción que crea o mueve una cita: toca la fila del proceso exigiendo que siga
 * ACTIVO. El UPDATE bloquea la fila hasta el commit, igual que el cierre del proceso (que también
 * la actualiza primero), así que crear/reprogramar y cerrar quedan serializados: o la cita entra
 * antes y el cierre la ve (409 o cancelación), o el cierre gana y aquí count = 0 → 400.
 */
export async function lockActiveProcess(tx: Prisma.TransactionClient, workspaceId: string, clinicalProcessId: string | null | undefined) {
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
 * Paciente del espacio y no archivado, proceso activo y profesional responsable. Son lecturas previas:
 * quien escribe debe volver a exigir el proceso ACTIVO con lockActiveProcess en su transacción.
 */
export async function resolveBookingTarget(
  prisma: PrismaService,
  workspaceId: string,
  actor: AuthUser,
  dto: { patientId: string; clinicalProcessId?: string; therapistId?: string },
) {
  const patient =
    await prisma.patient.findFirst({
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
    await resolveClinicalProcess(
      prisma,
      workspaceId,
      dto.patientId,
      dto.clinicalProcessId,
    );

  const therapistId =
    await resolveTherapistId(
      prisma,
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

  return { clinicalProcess, therapistId };
}

async function resolveClinicalProcess(
  prisma: PrismaService,
  workspaceId: string,
  patientId: string,
  requestedProcessId?: string,
) {
  if (requestedProcessId) {
    const clinicalProcess =
      await prisma.clinicalProcess.findFirst({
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
    await prisma.clinicalProcess.findMany({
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

async function resolveTherapistId(
  prisma: PrismaService,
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
    await prisma.workspaceMember.findFirst({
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
