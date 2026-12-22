import { ForbiddenException, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { assertStaffRole } from '../common/auth/assert-staff-role';
import { AuthUser } from '../common/decorators/current-user.decorator';
import { PrismaService } from '../database/prisma.service';
import { ACTION_PORTAL_OPENED, AGENDA_STEP_ACTIONS, portalEntryUrl, TASK_REVIEWED_WHERE } from './activation-signals';
import { localDaysBetween, planRedate } from './sample-data-redate';
import { assertDemoEnvironment } from './sample-data.service';

export const SAMPLE_DATA_REDATED = 'SAMPLE_DATA_REDATED';

type Meta = { ip?: string; userAgent?: string };
type Db = PrismaService | Prisma.TransactionClient;

// Mismas formas que packages/contracts/src/sample-data.ts (la API no depende del paquete).
export interface SampleFirstStepsContract {
  visible: boolean;
  steps: { agenda: boolean; taskReview: boolean; portal: boolean } | null;
  portalUrl: string | null;
}
export interface SampleRedateResultContract { redated: boolean; shiftDays: number; sessions: number }

const HIDDEN: SampleFirstStepsContract = { visible: false, steps: null, portalUrl: null };
const NOTHING: SampleRedateResultContract = { redated: false, shiftDays: 0, sessions: 0 };

/**
 * E1 · Primer minuto guiado (arreglo 2, revisión Argos 20/12):
 *  - firstSteps: estado de las tres acciones del PROPIO usuario («Tres cosas para probar») y la URL
 *    fija del portal para el QR. Lo decide el servidor: solo con DEMO_ENVIRONMENT=true exacto (si no,
 *    404), datos de ejemplo cargados y sin borrar, y solo para el OWNER (rol leído de la BD). Para
 *    el resto, visible=false. Lee solo action/createdAt de la auditoría del propio usuario: ni tareas,
 *    ni pacientes, ni metadata.
 *  - redate: desplaza las citas de los pacientes de ejemplo (isDemo) del propio espacio al día de
 *    entrada. Solo OWNER, idempotente (compare-and-set sobre sampleDataDatedAt) y auditado con
 *    recuentos (SAMPLE_DATA_REDATED, sin ids de paciente).
 */
@Injectable()
export class SampleDataGuideService {
  constructor(private readonly prisma: PrismaService) {}

  async firstSteps(workspaceId: string, actor: AuthUser): Promise<SampleFirstStepsContract> {
    assertDemoEnvironment();
    const role = await this.memberRole(this.prisma, workspaceId, actor);
    if (role !== 'OWNER') return HIDDEN;
    const workspace = await this.prisma.workspace.findUnique({ where: { id: workspaceId }, select: { sampleDataLoadedAt: true, sampleDataClearedAt: true } });
    const loadedAt = workspace?.sampleDataLoadedAt;
    if (!loadedAt || workspace.sampleDataClearedAt) return HIDDEN;

    const mine = { workspaceId, actorId: actor.sub, createdAt: { gte: loadedAt } };
    const [agenda, taskReview, portal] = await Promise.all([
      this.prisma.auditLog.count({ where: { ...mine, action: { in: [...AGENDA_STEP_ACTIONS] } } }),
      this.prisma.auditLog.count({ where: { ...mine, ...TASK_REVIEWED_WHERE } }),
      this.prisma.auditLog.count({ where: { ...mine, action: ACTION_PORTAL_OPENED } }),
    ]);
    return { visible: true, steps: { agenda: agenda > 0, taskReview: taskReview > 0, portal: portal > 0 }, portalUrl: portalEntryUrl() };
  }

  async redate(workspaceId: string, actor: AuthUser, meta: Meta, now: Date = new Date()): Promise<SampleRedateResultContract> {
    assertDemoEnvironment();
    return this.prisma.$transaction(async (tx) => {
      if ((await this.memberRole(tx, workspaceId, actor)) !== 'OWNER') throw new ForbiddenException('Solo el titular del espacio gestiona los datos de ejemplo');
      const workspace = await tx.workspace.findUnique({
        where: { id: workspaceId },
        select: { sampleDataLoadedAt: true, sampleDataClearedAt: true, sampleDataDatedAt: true },
      });
      if (!workspace?.sampleDataLoadedAt || workspace.sampleDataClearedAt) return NOTHING;
      const datedAt = workspace.sampleDataDatedAt ?? workspace.sampleDataLoadedAt;
      if (localDaysBetween(datedAt, now) <= 0) return NOTHING;

      const demoPatient = { workspaceId, isDemo: true };
      // Una solicitud del portal pendiente se refiere a una hora concreta: no se mueve nada.
      if ((await tx.appointmentRequest.count({ where: { workspaceId, status: 'PENDING', patient: demoPatient } })) > 0) return NOTHING;

      // Compare-and-set: dos peticiones a la vez no desplazan dos veces.
      const claim = await tx.workspace.updateMany({
        where: { id: workspaceId, sampleDataClearedAt: null, sampleDataLoadedAt: workspace.sampleDataLoadedAt, sampleDataDatedAt: workspace.sampleDataDatedAt },
        data: { sampleDataDatedAt: now },
      });
      if (claim.count !== 1) return NOTHING;

      const sessions = await tx.session.findMany({ where: { workspaceId, patient: demoPatient }, select: { id: true, startsAt: true, endsAt: true, seriesSlotAt: true } });
      const byId = new Map(sessions.map((s) => [s.id, s]));
      const plan = planRedate(sessions, datedAt, now);
      let moved = 0;
      for (const s of plan.sessions) {
        // Cita de una serie creada a mano en la prueba: su hora de pauta se desplaza lo mismo que la cita.
        const before = byId.get(s.id);
        const seriesSlotAt = before?.seriesSlotAt ? new Date(before.seriesSlotAt.getTime() + s.startsAt.getTime() - before.startsAt.getTime()) : undefined;
        const { count } = await tx.session.updateMany({
          where: { id: s.id, workspaceId, patient: demoPatient },
          data: { startsAt: s.startsAt, endsAt: s.endsAt, ...(seriesSlotAt ? { seriesSlotAt } : {}) },
        });
        moved += count;
      }
      await tx.auditLog.create({
        data: {
          workspaceId, actorId: actor.sub, action: SAMPLE_DATA_REDATED, entityType: 'Workspace', entityId: workspaceId,
          metadata: { dataset: 'E1', shiftDays: plan.shiftDays, sessions: moved }, ipAddress: meta.ip, userAgent: meta.userAgent,
        },
      });
      return { redated: true, shiftDays: plan.shiftDays, sessions: moved };
    }, { maxWait: 10_000, timeout: 30_000 });
  }

  /** Rol activo en el espacio según la BD (no el del token). Un token que no es de staff: 403. */
  private async memberRole(db: Db, workspaceId: string, actor: AuthUser) {
    assertStaffRole(actor);
    const member = await db.workspaceMember.findFirst({ where: { workspaceId, userId: actor.sub, status: 'ACTIVE' }, select: { role: true } });
    if (!member) throw new ForbiddenException('No autorizado');
    return member.role;
  }
}
