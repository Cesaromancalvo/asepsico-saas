import { ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { AuthUser } from '../common/decorators/current-user.decorator';
import { assertStaffRole } from '../common/auth/assert-staff-role';

/**
 * Punto ÚNICO de decisión del acceso al contenido clínico de un paciente.
 *
 * Regla (falla en cerrado):
 *  - Solo un miembro con `isClinician` (y rol distinto de ASSISTANT, según la BD, no el token)
 *    puede ver contenido clínico.
 *  - TREATING: tiene al menos un proceso ACTIVO con el paciente → ve el contenido clínico del
 *    paciente (lectura y escritura), salvo las notas internas de otros autores.
 *  - FORMER_AUTHOR: no tiene proceso activo pero es autor de algún proceso del paciente → solo
 *    LECTURA de lo suyo (sus procesos, sus sesiones, sus informes y documentos...). Nada de lo
 *    que no se pueda atribuir a un autor (historia, objetivos, escalas, motivo de consulta).
 *  - Cualquier otro caso (OWNER/ADMIN que no trata, ASSISTANT, clínico sin proceso, miembro
 *    no encontrado, error de datos) → sin acceso. Los intentos denegados se auditan.
 *
 * Ser OWNER o ADMIN no da acceso clínico: solo operaciones administrativas.
 */

/**
 * EXCEPTIONAL (docs/producto/acceso-excepcional.md): OWNER/ADMIN con un acceso excepcional vigente
 * para ESTE paciente, registrado con ESTA sesión de autenticación (que sigue viva). Lectura de lo
 * mismo que TREATING salvo las notas internas ajenas; nunca escritura (assertTreating no lo acepta).
 * Cada lectura se audita con el exceptionalAccessId.
 */
export type ClinicalAccessLevel = 'TREATING' | 'FORMER_AUTHOR' | 'EXCEPTIONAL';

/** Ventana temporal de un proceso propio (para acotar la mensajería a "lo suyo"). */
export interface ProcessWindow { from: Date; to: Date | null }

export interface ClinicalScope {
  level: ClinicalAccessLevel;
  actorId: string;
  /** Procesos del actor con este paciente (cualquier estado). */
  ownProcessIds: string[];
  /** Procesos ACTIVOS del actor con este paciente. */
  activeProcessIds: string[];
  /**
   * Ventanas [alta del proceso, fin] de los procesos propios. Se usa `createdAt` (no `startedAt`,
   * que el usuario puede fijar hacia atrás) para no abrir mensajes anteriores a su tratamiento.
   */
  processWindows: ProcessWindow[];
  /** Solo en EXCEPTIONAL: el acceso que lo concede y su código. */
  exceptionalAccessId?: string;
  exceptionalReasonCode?: string;
}

/** ¿El nivel da lectura de TODO el contenido del paciente (no solo lo propio)? */
export function readsWholeRecord(scope: Pick<ClinicalScope, 'level'> | null | undefined): boolean {
  return scope?.level === 'TREATING' || scope?.level === 'EXCEPTIONAL';
}

export interface MemberClinicalProfile { role: string; isClinician: boolean }

export type DenialReason = 'ROLE' | 'NOT_MEMBER' | 'NOT_CLINICIAN' | 'NO_PROCESS' | 'READ_ONLY' | 'NOT_AUTHOR' | 'FOREIGN_HISTORY';

type PatientRow = NonNullable<Awaited<ReturnType<PrismaService['patient']['findFirst']>>>;

const NON_CLINICAL_ROLES = new Set(['ASSISTANT']);

@Injectable()
export class ClinicalAccessService {
  private readonly logger = new Logger(ClinicalAccessService.name);

  constructor(protected readonly prisma: PrismaService) {}

  /** Perfil clínico del miembro según la BD (no según el token). null si no es miembro. */
  async getMemberProfile(workspaceId: string, actor: AuthUser): Promise<MemberClinicalProfile | null> {
    if (!actor?.sub || !workspaceId) return null;
    const member = await this.prisma.workspaceMember.findFirst({
      where: { workspaceId, userId: actor.sub, status: 'ACTIVE' },
      select: { role: true, isClinician: true },
    });
    return member ? { role: member.role, isClinician: member.isClinician === true } : null;
  }

  /** ¿Es profesional clínico en este workspace? (rol no ASSISTANT en token y BD, y perfil clínico). */
  async isClinician(workspaceId: string, actor: AuthUser): Promise<boolean> {
    if (!actor || NON_CLINICAL_ROLES.has(actor.role)) return false;
    const profile = await this.getMemberProfile(workspaceId, actor);
    return Boolean(profile && isClinicalProfile(profile));
  }

  /**
   * Barrera de entrada por rol de un módulo clínico (procesos, mensajería, exportación...). Si el
   * rol no está permitido, audita CLINICAL_ACCESS_DENIED (reason ROLE, sin contenido) y lanza
   * 403, igual que el resto de denegaciones. Lista blanca: un rol desconocido también se deniega.
   */
  async assertRoleAllowed(workspaceId: string, actor: AuthUser, allowedRoles: readonly string[], resource: string, message: string, patientId?: string) {
    if (actor && allowedRoles.includes(actor.role)) return;
    await this.auditDenied(workspaceId, actor, resource, 'ROLE', patientId);
    throw new ForbiddenException(message);
  }

  /** Exige ser profesional clínico (sin mirar pacientes): biblioteca de tareas, etc. */
  async assertClinician(workspaceId: string, actor: AuthUser, resource: string) {
    assertStaffRole(actor);
    if (!(await this.isClinician(workspaceId, actor))) {
      await this.auditDenied(workspaceId, actor, resource, NON_CLINICAL_ROLES.has(actor.role) ? 'ROLE' : 'NOT_CLINICIAN');
      throw new ForbiddenException('No tienes acceso al contenido clínico');
    }
  }

  /**
   * Nivel de acceso del actor al paciente, o null si no tiene ninguno. No lanza por falta de
   * acceso (para vistas que degradan a datos administrativos); el paciente debe existir antes.
   */
  async resolveScope(workspaceId: string, actor: AuthUser, patientId: string, readResource?: string): Promise<ClinicalScope | null> {
    const decision = await this.decide(workspaceId, actor, patientId);
    if (decision.scope?.level === 'EXCEPTIONAL' && readResource) await this.auditExceptionalRead(workspaceId, actor, patientId, readResource, decision.scope);
    return decision.scope;
  }

  /**
   * Exige lectura de TODO el contenido del paciente: TREATING o EXCEPTIONAL. Para lecturas de
   * contenido no atribuible a un autor (motivo, historia, objetivos, escalas, resumen). Nunca
   * para escrituras (esas usan assertTreating).
   */
  async assertCanReadWholeRecord(workspaceId: string, actor: AuthUser, patientId: string, resource: string) {
    const { patient, scope, reason } = await this.decide(workspaceId, actor, patientId, true);
    if (!scope || !readsWholeRecord(scope)) {
      await this.auditDenied(workspaceId, actor, resource, scope ? 'READ_ONLY' : reason!, patientId);
      throw new ForbiddenException('No tienes acceso al contenido clínico de este paciente');
    }
    if (scope.level === 'EXCEPTIONAL') await this.auditExceptionalRead(workspaceId, actor, patientId, resource, scope);
    return { patient: patient!, scope };
  }

  /** CA2.1: cada lectura con acceso excepcional queda ligada al exceptionalAccessId. */
  async auditExceptionalRead(workspaceId: string, actor: AuthUser, patientId: string, resource: string, scope: ClinicalScope) {
    await this.prisma.auditLog.create({
      data: {
        workspaceId,
        actorId: actor.sub,
        action: 'EXCEPTIONAL_ACCESS_READ',
        entityType: 'Patient',
        entityId: patientId,
        metadata: { resource, exceptionalAccessId: scope.exceptionalAccessId ?? null, reasonCode: scope.exceptionalReasonCode ?? null },
      },
    });
  }

  /**
   * Ids de pacientes que el actor está TRATANDO (proceso ACTIVO propio) si es clínico. Para
   * listados que deciden fila a fila (procesos, bandeja de mensajes, avisos del panel).
   */
  async treatingPatientIds(workspaceId: string, actor: AuthUser): Promise<Set<string>> {
    return (await this.listingContext(workspaceId, actor)).treatingPatientIds;
  }

  /** Contexto para listados: si es clínico y a qué pacientes trata ahora. */
  async listingContext(workspaceId: string, actor: AuthUser): Promise<{ isClinician: boolean; treatingPatientIds: Set<string> }> {
    if (!(await this.isClinician(workspaceId, actor))) return { isClinician: false, treatingPatientIds: new Set() };
    const rows = await this.prisma.clinicalProcess.findMany({
      where: { workspaceId, therapistId: actor.sub, status: 'ACTIVE' },
      select: { patientId: true },
    });
    return { isClinician: true, treatingPatientIds: new Set(rows.map((row) => row.patientId)) };
  }

  /**
   * Alcance de cada paciente que el actor TRATA ahora (el mismo que resolveScope, en una sola consulta).
   * Para recuentos de varios pacientes a la vez. Vacío si no es clínico.
   */
  async treatingScopes(workspaceId: string, actor: AuthUser): Promise<Map<string, ClinicalScope>> {
    if (!(await this.isClinician(workspaceId, actor))) return new Map();
    const processes = await this.prisma.clinicalProcess.findMany({
      where: { workspaceId, therapistId: actor.sub },
      select: { patientId: true, ...SCOPE_PROCESS_SELECT },
    });
    const byPatient = new Map<string, typeof processes>();
    for (const process of processes) byPatient.set(process.patientId, [...(byPatient.get(process.patientId) ?? []), process]);
    const scopes = new Map<string, ClinicalScope>();
    for (const [patientId, own] of byPatient) {
      const scope = scopeOf(actor, own);
      if (scope?.level === 'TREATING') scopes.set(patientId, scope);
    }
    return scopes;
  }

  /**
   * Exige acceso de TRATAMIENTO (proceso ACTIVO propio con el paciente). Es la comprobación por
   * defecto de todo endpoint clínico: lecturas no atribuibles a un autor y todas las escrituras.
   * Devuelve la fila del paciente (acotada al workspace).
   */
  async assertPatientClinicalAccess(workspaceId: string, actor: AuthUser, patientId: string, resource = 'patient-clinical'): Promise<PatientRow> {
    const { patient } = await this.assertTreating(workspaceId, actor, patientId, resource);
    return patient;
  }

  async assertTreating(workspaceId: string, actor: AuthUser, patientId: string, resource: string) {
    const { patient, scope, reason } = await this.decide(workspaceId, actor, patientId, true);
    // EXCEPTIONAL nunca escribe (CA2.3): solo TREATING pasa.
    if (!scope || scope.level !== 'TREATING') {
      await this.auditDenied(workspaceId, actor, resource, scope ? 'READ_ONLY' : reason!, patientId);
      throw new ForbiddenException(scope
        ? 'Solo lectura: tu proceso con este paciente no está activo'
        : 'No tienes acceso al contenido clínico de este paciente');
    }
    return { patient: patient!, scope };
  }

  /**
   * ¿Trata el actor al paciente AHORA? Dentro de la transacción de quien llama y con sus procesos
   * bloqueados: si otro cambio los está pausando, cerrando o reasignando, espera a su resultado, y hasta el
   * fin de esta transacción no pueden cambiar. Misma regla que TREATING (el acceso excepcional no cuenta).
   * No audita: la denegación la decide y la audita quien llama.
   */
  async lockTreating(tx: Pick<Prisma.TransactionClient, 'workspaceMember' | '$queryRaw'>, workspaceId: string, actor: AuthUser, patientId: string): Promise<boolean> {
    if (!actor?.sub || !workspaceId || !patientId || NON_CLINICAL_ROLES.has(actor.role)) return false;
    const member = await tx.workspaceMember.findFirst({ where: { workspaceId, userId: actor.sub, status: 'ACTIVE' }, select: { role: true, isClinician: true } });
    if (!member || !isClinicalProfile({ role: member.role, isClinician: member.isClinician === true })) return false;
    const rows = await tx.$queryRaw<Array<{ id: string }>>`SELECT "id" FROM "ClinicalProcess" WHERE "workspaceId" = ${workspaceId} AND "patientId" = ${patientId} AND "therapistId" = ${actor.sub} AND "status" = 'ACTIVE' ORDER BY "id" FOR SHARE`;
    return rows.length > 0;
  }

  /**
   * Exige acceso de LECTURA: TREATING, o FORMER_AUTHOR (el llamador DEBE filtrar entonces por
   * autor con `scope`). Solo para endpoints que saben acotar a lo propio.
   */
  async assertCanRead(workspaceId: string, actor: AuthUser, patientId: string, resource: string) {
    const { patient, scope, reason } = await this.decide(workspaceId, actor, patientId, true);
    if (!scope) {
      await this.auditDenied(workspaceId, actor, resource, reason!, patientId);
      throw new ForbiddenException('No tienes acceso al contenido clínico de este paciente');
    }
    if (scope.level === 'EXCEPTIONAL') await this.auditExceptionalRead(workspaceId, actor, patientId, resource, scope);
    return { patient: patient!, scope };
  }

  /** Registra un intento denegado. Nunca bloquea la denegación si la auditoría falla. */
  async auditDenied(workspaceId: string, actor: AuthUser, resource: string, reason: DenialReason, patientId?: string) {
    try {
      await this.prisma.auditLog.create({
        data: {
          workspaceId,
          actorId: actor?.sub ?? null,
          action: 'CLINICAL_ACCESS_DENIED',
          entityType: 'Patient',
          entityId: patientId ?? null,
          // Solo ids y códigos: nunca contenido.
          metadata: { resource, reason, role: actor?.role ?? null } as Prisma.InputJsonValue,
        },
      });
    } catch {
      this.logger.warn(`No se pudo auditar un acceso clínico denegado (${resource}, ${reason})`);
    }
  }

  // ---------------------------------------------------------------------------------------

  private async decide(workspaceId: string, actor: AuthUser, patientId: string, requirePatient = false): Promise<{ patient: PatientRow | null; scope: ClinicalScope | null; reason?: DenialReason }> {
    assertStaffRole(actor);
    // Rol no clínico en el token: se deniega sin tocar el paciente (ni confirmar su existencia).
    if (NON_CLINICAL_ROLES.has(actor.role)) return { patient: null, scope: null, reason: 'ROLE' };

    let patient: PatientRow | null = null;
    if (requirePatient) {
      patient = await this.prisma.patient.findFirst({ where: { id: patientId, workspaceId } });
      if (!patient) throw new NotFoundException('Paciente no encontrado');
    }

    const profile = await this.getMemberProfile(workspaceId, actor);
    if (!profile) return { patient, scope: null, reason: 'NOT_MEMBER' };
    if (NON_CLINICAL_ROLES.has(profile.role)) return { patient, scope: null, reason: 'ROLE' };

    const e1 = isClinicalProfile(profile) ? await this.decideByProcesses(workspaceId, actor, patientId) : null;
    if (e1?.level === 'TREATING') return { patient, scope: e1 };

    // Excepción a E1: acceso excepcional vigente (solo OWNER/ADMIN según la BD).
    const exceptional = await this.findLiveExceptionalAccess(workspaceId, actor, profile, patientId);
    if (exceptional) {
      return {
        patient,
        scope: {
          level: 'EXCEPTIONAL',
          actorId: actor.sub,
          ownProcessIds: e1?.ownProcessIds ?? [],
          activeProcessIds: [],
          // Lectura de la conversación del paciente durante la ventana (solo lectura).
          processWindows: [{ from: new Date(0), to: null }],
          exceptionalAccessId: exceptional.id,
          exceptionalReasonCode: exceptional.reasonCode,
        },
      };
    }
    if (e1) return { patient, scope: e1 };
    return { patient, scope: null, reason: isClinicalProfile(profile) ? 'NO_PROCESS' : 'NOT_CLINICIAN' };
  }

  private async decideByProcesses(workspaceId: string, actor: AuthUser, patientId: string): Promise<ClinicalScope | null> {
    const processes = await this.prisma.clinicalProcess.findMany({
      where: { workspaceId, patientId, therapistId: actor.sub },
      select: SCOPE_PROCESS_SELECT,
    });
    return scopeOf(actor, processes);
  }

  /**
   * Acceso excepcional vigente (C3, todo en el servidor y en cada petición):
   *  - el actor es OWNER/ADMIN en la BD (si pierde el rol, deja de valer);
   *  - registro del mismo workspace, paciente y actor; no cerrado, no bloqueado, no migrado;
   *  - `expiresAt` en el futuro;
   *  - registrado con la sesión de ESTA petición (`sid` del token) y esa sesión sigue viva
   *    (refresh token de esa familia sin revocar ni caducar). Otra sesión u otro dispositivo no
   *    lo heredan; tras logout, un access token aún no caducado tampoco;
   *  - el paciente sigue sin borrar.
   */
  private async findLiveExceptionalAccess(workspaceId: string, actor: AuthUser, profile: MemberClinicalProfile, patientId: string) {
    if (profile.role !== 'OWNER' && profile.role !== 'ADMIN') return null;
    const sid = actor.sid;
    if (typeof sid !== 'string' || !sid) return null;
    const now = new Date();
    const access = await this.prisma.exceptionalAccessJustification.findFirst({
      where: {
        workspaceId, patientId, actorId: actor.sub, authSessionId: sid,
        closedAt: null, blockedAt: null, migratedFromAuditLogId: null, expiresAt: { gt: now },
      },
      orderBy: { createdAt: 'desc' },
      select: { id: true, reasonCode: true },
    });
    if (!access) return null;
    const [session, livePatient] = await Promise.all([
      this.prisma.refreshToken.findFirst({ where: { family: sid, userId: actor.sub, workspaceId, revokedAt: null, expiresAt: { gt: now } }, select: { id: true } }),
      this.prisma.patient.findFirst({ where: { id: patientId, workspaceId, deletedAt: null, blockedAt: null }, select: { id: true } }),
    ]);
    if (!session || !livePatient) return null;
    return access;
  }
}

/**
 * Perfil clínico efectivo, decidido por el rol de la BD: THERAPIST siempre, ASSISTANT nunca y
 * OWNER/ADMIN según isClinician. Cualquier otro rol → no (falla en cerrado). La BD lo garantiza
 * además con CHECK para que el atributo nunca contradiga al rol.
 */
export function isClinicalProfile(profile: MemberClinicalProfile): boolean {
  if (profile.role === 'THERAPIST') return true;
  if (profile.role === 'OWNER' || profile.role === 'ADMIN') return profile.isClinician === true;
  return false;
}

const SCOPE_PROCESS_SELECT = { id: true, status: true, createdAt: true, endedAt: true, pausedAt: true, updatedAt: true } as const;
type ScopeProcess = { id: string; status: string; createdAt: Date; endedAt: Date | null; pausedAt: Date | null; updatedAt: Date };

/** Alcance que dan los procesos PROPIOS del actor con un paciente; null si no tiene ninguno. */
function scopeOf(actor: AuthUser, processes: ScopeProcess[]): ClinicalScope | null {
  if (!processes.length) return null;
  const active = processes.filter((process) => process.status === 'ACTIVE');
  return {
    level: active.length ? 'TREATING' : 'FORMER_AUTHOR',
    actorId: actor.sub,
    ownProcessIds: processes.map((process) => process.id),
    activeProcessIds: active.map((process) => process.id),
    processWindows: processes.map((process) => ({
      from: new Date(process.createdAt),
      // Proceso activo: ventana abierta. Cerrado o de alta: hasta endedAt. En pausa: hasta pausedAt
      // (updatedAt solo como último recurso, para datos sin ninguna de las dos fechas).
      to: process.status === 'ACTIVE' ? null : new Date(process.endedAt ?? process.pausedAt ?? process.updatedAt),
    })),
  };
}

/** Filtro Prisma de mensajes dentro de las ventanas de los procesos propios. */
export function messageWindowFilter(scope: ClinicalScope): Prisma.MessageWhereInput {
  if (!scope.processWindows.length) return { id: { in: [] } };
  return {
    OR: scope.processWindows.map((window) => ({
      createdAt: { gte: window.from, ...(window.to ? { lte: window.to } : {}) },
    })),
  };
}
