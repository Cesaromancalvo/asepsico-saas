import { Injectable, NotFoundException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import {
  ACTION_MESSAGE_SENT, ACTION_PORTAL_OPENED, ACTION_TASK_UPDATED, AGENDA_REPORT_ACTIONS, TASK_REVIEWED_WHERE,
} from '../sample-data/activation-signals';
import { platformAdminEmails } from './platform-admin.config';
import { ACTIVATION_WINDOW_DAYS, ActivationInput, ActivationReport, buildActivationReport } from './platform-activation.view';
import { PLATFORM_AUDIT_ACTIONS, writePlatformAudit } from './platform-audit';

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Interruptor del informe. Apagado salvo E1_ACTIVATION_REPORT_ENABLED="true" EXACTO, y además solo
 * en el entorno del piloto demo (DEMO_ENVIRONMENT="true" EXACTO). Revisión Argos 20/12, condición 6:
 * no se enciende hasta que Lex publique en las condiciones del E1 que medimos fechas y recuentos.
 */
export function activationReportEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.DEMO_ENVIRONMENT === 'true' && env.E1_ACTIVATION_REPORT_ENABLED === 'true';
}

/**
 * Informe de activación del E1 (solo PLATFORM_ADMIN; ver PlatformAdminGuard). Revisión Argos 20/12.
 *
 * - Se calcula al consultarlo: no crea tabla, caché ni telemetría nueva. Solo escribe la auditoría
 *   de plataforma PLATFORM_ACTIVATION_VIEWED con { workspaces: n }, en la misma transacción.
 * - Lista cerrada de lecturas: Workspace.sampleDataLoadedAt/sampleDataClearedAt (más id y purgedAt
 *   para numerar y filtrar), User.totpEnabled del titular, RefreshToken.createdAt del titular (días
 *   distintos) y AuditLog action/createdAt del titular. Nunca metadata, entityId, IP, navegador,
 *   nombres ni emails; nada de TherapeuticTask, Patient, Session ni Message.
 * - Sin cruce entre espacios: cada espacio se consulta por separado, filtrando por su workspaceId y
 *   por su titular, y dentro de su ventana de 30 días desde la carga de los datos de ejemplo.
 * - Fuera: espacios purgados, sin datos de ejemplo y los del propio Jefe (miembro el actor, o con un
 *   titular que es PLATFORM_ADMIN). El alias es la posición por orden de carga entre TODOS los
 *   espacios con datos de ejemplo (las filas nunca se borran: la purga conserva la fila), así que es
 *   estable. La correspondencia alias-persona vive solo en el tracker privado de Iris.
 * - Sin logs de aplicación ni de la consulta ni de la respuesta.
 */
@Injectable()
export class PlatformActivationService {
  constructor(private readonly prisma: PrismaService) {}

  async report(actorId: string, now: Date = new Date()): Promise<ActivationReport> {
    if (!activationReportEnabled()) throw new NotFoundException();
    const admins = [...platformAdminEmails()];

    return this.prisma.$transaction(async (tx) => {
      const all = await tx.workspace.findMany({
        where: { sampleDataLoadedAt: { not: null } },
        orderBy: [{ sampleDataLoadedAt: 'asc' }, { id: 'asc' }],
        select: { id: true, sampleDataLoadedAt: true, sampleDataClearedAt: true, purgedAt: true },
      });
      const excluded = new Set(
        (await tx.workspace.findMany({
          where: {
            id: { in: all.map((w) => w.id) },
            members: { some: { OR: [{ userId: actorId }, ...(admins.length ? [{ role: 'OWNER' as const, user: { email: { in: admins } } }] : [])] } },
          },
          select: { id: true },
        })).map((w) => w.id),
      );

      const inputs: ActivationInput[] = [];
      for (const [index, workspace] of all.entries()) {
        if (workspace.purgedAt || excluded.has(workspace.id) || !workspace.sampleDataLoadedAt) continue;
        inputs.push(await this.collect(tx, workspace.id, index + 1, workspace.sampleDataLoadedAt, workspace.sampleDataClearedAt, now));
      }

      const report = buildActivationReport(inputs, now);
      await writePlatformAudit(tx, {
        actorId,
        action: PLATFORM_AUDIT_ACTIONS.ACTIVATION_VIEWED,
        entityType: 'ActivationReport',
        metadata: { workspaces: report.rows.length },
      });
      return report;
    }, { maxWait: 10_000, timeout: 30_000 });
  }

  private async collect(
    tx: Prisma.TransactionClient,
    workspaceId: string, position: number, loadedAt: Date, clearedAt: Date | null, now: Date,
  ): Promise<ActivationInput> {
    const windowEnd = new Date(Math.min(loadedAt.getTime() + ACTIVATION_WINDOW_DAYS * DAY_MS, now.getTime()));
    const window = { gte: loadedAt, lte: windowEnd };
    const owner = await tx.workspaceMember.findFirst({
      where: { workspaceId, role: 'OWNER', status: 'ACTIVE' },
      orderBy: { createdAt: 'asc' },
      select: { userId: true, user: { select: { totpEnabled: true } } },
    });
    const empty: ActivationInput = {
      position, loadedAt, clearedAt: null, mfaEnabled: false, accessTimes: [],
      firstPortalOpenedAt: null, firstTaskReviewedAt: null, agendaActions: 0, messagesSent: 0,
    };
    if (!owner) return empty;

    // Secuencial: una transacción interactiva usa una sola conexión.
    const groups = await tx.auditLog.groupBy({
        by: ['action'],
        where: {
          workspaceId, actorId: owner.userId, createdAt: window,
          OR: [{ action: { in: [ACTION_PORTAL_OPENED, ACTION_MESSAGE_SENT, ...AGENDA_REPORT_ACTIONS] } }, TASK_REVIEWED_WHERE],
        },
        _count: { _all: true },
        _min: { createdAt: true },
      });
    const tokens = await tx.refreshToken.findMany({ where: { workspaceId, userId: owner.userId, createdAt: window }, select: { createdAt: true } });
    const group = (action: string) => groups.find((g) => g.action === action);
    const agendaActions = groups.filter((g) => (AGENDA_REPORT_ACTIONS as readonly string[]).includes(g.action)).reduce((n, g) => n + g._count._all, 0);

    return {
      ...empty,
      clearedAt: clearedAt && clearedAt.getTime() <= windowEnd.getTime() ? clearedAt : null,
      mfaEnabled: owner.user.totpEnabled === true,
      accessTimes: tokens.map((t) => t.createdAt),
      firstPortalOpenedAt: group(ACTION_PORTAL_OPENED)?._min.createdAt ?? null,
      firstTaskReviewedAt: group(ACTION_TASK_UPDATED)?._min.createdAt ?? null,
      agendaActions,
      messagesSent: group(ACTION_MESSAGE_SENT)?._count._all ?? 0,
    };
  }
}
