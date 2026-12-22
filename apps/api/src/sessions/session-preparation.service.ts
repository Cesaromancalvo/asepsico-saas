import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import { AuthUser } from '../common/decorators/current-user.decorator';
import { assertStaffRole } from '../common/auth/assert-staff-role';
import { decryptAssessment, decryptProcess, decryptSession, decryptTask, decryptTherapyGoal } from '../common/crypto/clinical-crypto';
import { ClinicalAccessService, ClinicalScope, messageWindowFilter } from '../clinical-access/clinical-access.service';

export const PREPARATION_EXCERPT_LENGTH = 600;
const MAX_TASKS = 10;
const MAX_GOALS = 10;
const MAX_ASSESSMENTS_READ = 50;
const SUBMITTED_TASK_STATUSES = ['SUBMITTED', 'CHANGES_REQUESTED', 'COMPLETED'];

/**
 * M2 · «Preparar la sesión» (sin IA). Lectura, en una sola respuesta, de lo que la profesional
 * necesita cinco minutos antes de la cita: su última nota, los objetivos de su proceso, las tareas
 * entregadas, las últimas escalas y los mensajes sin leer. Contrato en
 * packages/contracts/src/session-preparation.ts.
 *
 * Acceso (todo por ClinicalAccessService, nunca por rol; falla en cerrado y audita las denegaciones):
 *  - ASSISTANT → 403 antes de leer la cita (no confirma que exista).
 *  - Sin nivel clínico con el paciente, o solo acceso excepcional → 403. Preparar una sesión es del
 *    profesional que trata; el acceso excepcional es de consulta puntual y no entra aquí.
 *  - TREATING (proceso ACTIVO propio) → todo, menos notas internas ajenas.
 *  - FORMER_AUTHOR (su proceso está en pausa o cerrado) → solo lectura y solo lo suyo (su nota y su
 *    proceso); nada que no se pueda atribuir a un autor (objetivos del paciente, escalas, tareas,
 *    mensajes). Y solo sus propias citas.
 * Toda consulta filtra por workspaceId (directo o a través del paciente). Cada apertura se audita.
 */
@Injectable()
export class SessionPreparationService {
  constructor(private readonly prisma: PrismaService, private readonly access: ClinicalAccessService) {}

  private db(): any {
    return this.prisma as any;
  }

  async prepare(workspaceId: string, actor: AuthUser, sessionId: string) {
    assertStaffRole(actor);
    await this.access.assertRoleAllowed(workspaceId, actor, ['OWNER', 'ADMIN', 'THERAPIST'], 'session-preparation', 'No tienes acceso al contenido clínico');

    const session = await this.db().session.findFirst({
      where: { id: sessionId, workspaceId },
      select: { id: true, patientId: true, therapistId: true, clinicalProcessId: true, startsAt: true, endsAt: true, status: true },
    });
    if (!session) throw new NotFoundException('Sesión no encontrada');

    const scope = await this.access.resolveScope(workspaceId, actor, session.patientId);
    const isAuthor = session.therapistId === actor.sub;
    if (!scope || scope.level === 'EXCEPTIONAL') {
      const reason = (await this.access.isClinician(workspaceId, actor)) ? 'NO_PROCESS' : 'NOT_CLINICIAN';
      await this.access.auditDenied(workspaceId, actor, 'session-preparation', reason, session.patientId);
      throw new ForbiddenException('No tienes acceso al contenido clínico de este paciente');
    }
    if (scope.level === 'FORMER_AUTHOR' && !isAuthor) {
      await this.access.auditDenied(workspaceId, actor, 'session-preparation', 'NOT_AUTHOR', session.patientId);
      throw new ForbiddenException('No tienes acceso al contenido clínico de esta cita');
    }
    const treating = scope.level === 'TREATING';

    const patient = await this.db().patient.findFirst({ where: { id: session.patientId, workspaceId }, select: { id: true, firstName: true, lastName: true } });
    if (!patient) throw new NotFoundException('Paciente no encontrado');

    const startsAt = new Date(session.startsAt);
    // findMany + take 1 (en vez de findFirst) para «la más reciente»: orden explícito y único.
    const [[previous], [lastNoteRow], process] = await Promise.all([
      this.db().session.findMany({
        where: { workspaceId, patientId: session.patientId, therapistId: actor.sub, status: 'COMPLETED', startsAt: { lt: startsAt }, id: { not: session.id } },
        orderBy: { startsAt: 'desc' },
        take: 1,
        select: { id: true, startsAt: true },
      }),
      this.db().session.findMany({
        where: { workspaceId, patientId: session.patientId, therapistId: actor.sub, startsAt: { lt: startsAt }, id: { not: session.id }, notes: { not: null } },
        orderBy: { startsAt: 'desc' },
        take: 1,
        select: { id: true, startsAt: true, notes: true, internalSummary: true },
      }),
      this.ownProcess(workspaceId, actor, session, scope),
    ]);
    const since: Date | null = previous ? new Date(previous.startsAt) : null;

    const [therapyGoals, tasks, scales, unreadMessages] = treating
      ? await Promise.all([
        this.therapyGoals(workspaceId, session.patientId),
        this.tasks(workspaceId, session.patientId, since),
        this.scales(workspaceId, session.patientId),
        this.unreadMessages(workspaceId, session.patientId, scope),
      ])
      : [null, null, null, null];

    await this.db().auditLog.create({
      data: {
        workspaceId, actorId: actor.sub, action: 'SESSION_PREPARATION_VIEWED', entityType: 'Session', entityId: session.id,
        metadata: { patientId: session.patientId, level: scope.level },
      },
    });

    return {
      session: {
        id: session.id,
        startsAt: toIso(session.startsAt),
        endsAt: toIso(session.endsAt),
        status: session.status,
        patient: { id: patient.id, firstName: patient.firstName, lastName: patient.lastName },
      },
      level: scope.level,
      readOnly: !treating,
      since: since ? since.toISOString() : null,
      lastNote: lastNote(lastNoteRow),
      process,
      therapyGoals,
      tasks,
      scales,
      unreadMessages,
    };
  }

  /**
   * Proceso PROPIO: el de la cita si es suyo; si no, su proceso ACTIVO con el paciente; si no, el
   * suyo más reciente. Las notas internas del proceso solo las ve su autora (que aquí siempre es ella).
   */
  private async ownProcess(workspaceId: string, actor: AuthUser, session: { patientId: string; clinicalProcessId: string | null }, scope: ClinicalScope) {
    const ids = scope.ownProcessIds;
    if (!ids.length) return null;
    const preferred = session.clinicalProcessId && ids.includes(session.clinicalProcessId)
      ? session.clinicalProcessId
      : scope.activeProcessIds[0] ?? null;
    const select = { id: true, therapistId: true, title: true, status: true, goals: true, internalNotes: true };
    const row = preferred
      ? await this.db().clinicalProcess.findFirst({ where: { id: preferred, workspaceId, patientId: session.patientId, therapistId: actor.sub }, select })
      : (await this.db().clinicalProcess.findMany({ where: { workspaceId, patientId: session.patientId, therapistId: actor.sub }, orderBy: { updatedAt: 'desc' }, take: 1, select }))[0];
    if (!row || row.therapistId !== actor.sub) return null;
    const process = decryptProcess(row);
    return { id: process.id, title: process.title, status: process.status, goals: process.goals ?? null, internalNotes: process.internalNotes ?? null };
  }

  private async therapyGoals(workspaceId: string, patientId: string) {
    const rows = await this.db().therapyGoal.findMany({
      where: { patientId, patient: { workspaceId }, status: 'ACTIVE' },
      orderBy: { priority: 'asc' },
      take: MAX_GOALS,
      select: { id: true, title: true, status: true, priority: true, targetDate: true },
    });
    return rows.map((row: any) => {
      const goal = decryptTherapyGoal(row);
      return { id: goal.id, title: goal.title, status: goal.status, priority: goal.priority, targetDate: goal.targetDate ? toIso(goal.targetDate) : null };
    });
  }

  /** Entregadas desde la última cita realizada, o pendientes de revisar. Sin instrucciones ni respuesta. */
  private async tasks(workspaceId: string, patientId: string, since: Date | null) {
    const rows = await this.db().therapeuticTask.findMany({
      where: {
        patientId, patient: { workspaceId }, status: { in: SUBMITTED_TASK_STATUSES }, submittedAt: { not: null },
        OR: [{ status: 'SUBMITTED' }, ...(since ? [{ submittedAt: { gte: since } }] : [])],
      },
      orderBy: { submittedAt: 'desc' },
      take: MAX_TASKS,
      select: { id: true, title: true, status: true, submittedAt: true, reviewedAt: true },
    });
    return rows.map((row: any) => {
      const task = decryptTask(row);
      return { id: task.id, title: task.title, status: task.status, submittedAt: task.submittedAt ? toIso(task.submittedAt) : null, reviewedAt: task.reviewedAt ? toIso(task.reviewedAt) : null };
    });
  }

  /** Última puntuación de cada escala y la anterior. Sin respuestas, interpretación ni notas. */
  private async scales(workspaceId: string, patientId: string) {
    const rows = await this.db().clinicalAssessment.findMany({
      where: { patientId, patient: { workspaceId } },
      orderBy: { administeredAt: 'desc' },
      take: MAX_ASSESSMENTS_READ,
      select: { id: true, scaleCode: true, scaleName: true, administeredAt: true, result: true },
    });
    const byScale = new Map<string, any[]>();
    for (const row of rows) {
      const a = decryptAssessment({ id: row.id, scaleCode: row.scaleCode, scaleName: row.scaleName, administeredAt: row.administeredAt, result: row.result });
      byScale.set(a.scaleCode, [...(byScale.get(a.scaleCode) ?? []), a]);
    }
    return [...byScale.values()].map(([latest, previous]) => ({
      scaleCode: latest.scaleCode,
      scaleName: latest.scaleName,
      administeredAt: toIso(latest.administeredAt),
      totalScore: latest.totalScore,
      severity: latest.severity,
      riskFlag: latest.riskFlag,
      previousTotalScore: previous ? previous.totalScore : null,
      previousAdministeredAt: previous ? toIso(previous.administeredAt) : null,
    }));
  }

  /** Mensajes del paciente sin leer, dentro de las ventanas de sus procesos (como la bandeja). */
  private async unreadMessages(workspaceId: string, patientId: string, scope: ClinicalScope) {
    const conversation = await this.db().conversation.findFirst({ where: { workspaceId, patientId }, select: { id: true } });
    if (!conversation) return 0;
    return this.db().message.count({ where: { conversationId: conversation.id, senderType: 'PATIENT', readByProfessionalAt: null, ...messageWindowFilter(scope) } });
  }
}

function toIso(value: Date | string): string {
  return new Date(value).toISOString();
}

function lastNote(row: any) {
  if (!row) return null;
  const decrypted = decryptSession(row);
  const notes = String(decrypted.notes ?? '');
  return {
    sessionId: row.id,
    startsAt: toIso(row.startsAt),
    excerpt: notes.slice(0, PREPARATION_EXCERPT_LENGTH),
    truncated: notes.length > PREPARATION_EXCERPT_LENGTH,
    // La sesión es del actor (therapistId = actor.sub): su resumen interno es suyo.
    internalSummary: decrypted.internalSummary ?? null,
  };
}
