import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';
import { ClinicalAccessService } from '../clinical-access/clinical-access.service';
import { assertStaffRole } from '../common/auth/assert-staff-role';
import { AuthUser } from '../common/decorators/current-user.decorator';
import { PrismaService } from '../database/prisma.service';
import { isAccessorAllowed, isPatientPortalOpen } from '../portal/portal-access-mode.util';
import { isReleasedEmail } from '../portal/portal-email.util';
import { withdrawPendingRequestsOfPatient } from '../scheduling/appointment-request-lifecycle.util';
import { lockPatientBooking } from '../scheduling/schedule-lock.util';
import { ChangePortalAccountEmailDto, PortalActivationCodeDto, PreparePortalAccountDto } from './dto/portal-account.dto';
import { PortalActivationService } from './portal-activation.service';
import {
  accessModeNotAllowed, accountAlreadyExists, accountChanged, emailUnavailable, errorCode, guardianActivationOpen, guardianNotAvailable,
  notifyOtherTreatingProfessionals, patientClosed, pendingAccountData, treatingOnly, usedAccountIds,
} from './portal-account.rules';

type Tx = Prisma.TransactionClient;
const ACCOUNT_SELECT = {
  id: true, email: true, accessorType: true, guardianName: true, guardianRelationship: true, isActive: true, pendingActivation: true,
  emailVerifiedAt: true, mustChangePassword: true, lastLoginAt: true, createdAt: true,
  privacyNoticeVersion: true, privacyNoticeAcknowledgedAt: true, portalTermsVersion: true, portalTermsAcceptedAt: true,
} satisfies Prisma.PatientPortalAccountSelect;
const PATIENT_SELECT = { id: true, status: true, portalAccessMode: true, isDemo: true } satisfies Prisma.PatientSelect;
type Account = Prisma.PatientPortalAccountGetPayload<{ select: typeof ACCOUNT_SELECT }>;
type Patient = Prisma.PatientGetPayload<{ select: typeof PATIENT_SELECT }>;

const isLive = (account: Pick<Account, 'isActive' | 'pendingActivation'>) => account.isActive || account.pendingActivation;
const normalizeEmail = (email: string) => email.toLowerCase().trim();
const PURPOSE_LABEL = { ACTIVATE: 'activar', REACTIVATE: 'reactivar', RESET: 'poner una contraseña nueva en' } as const;

/**
 * Cuentas del portal vistas por la consulta: preparar, corregir el correo, dar el código y desactivar.
 * El código solo lo recibe quien trata al paciente (proceso ACTIVO); los demás preparan o cierran. Nadie de
 * la consulta elige ni ve una contraseña. Toda escritura empieza bloqueando la fila del paciente, así que
 * dos operaciones sobre sus cuentas van siempre una detrás de otra.
 */
@Injectable()
export class PortalAccountsService {
  constructor(private readonly prisma: PrismaService, private readonly access: ClinicalAccessService) {}

  async list(workspaceId: string, actor: AuthUser, patientId: string) {
    const patient = await this.patientOrFail(this.prisma, workspaceId, patientId);
    await this.assertStaffOrTreating(workspaceId, actor, patientId, 'portal-accounts');
    return this.view(this.prisma, workspaceId, patient, await this.treats(workspaceId, actor, patientId));
  }

  /** Deja una cuenta pendiente, sin código. Nunca crea una segunda cuenta del propio paciente. */
  async prepare(workspaceId: string, actor: AuthUser, patientId: string, dto: PreparePortalAccountDto) {
    await this.patientOrFail(this.prisma, workspaceId, patientId);
    await this.assertStaffOrTreating(workspaceId, actor, patientId, 'portal-account-prepare');
    const treats = await this.treats(workspaceId, actor, patientId);
    const email = normalizeEmail(dto.email);
    const accessorType = dto.accessorType ?? 'PATIENT';

    return this.write(workspaceId, actor, patientId, async (tx) => {
      const patient = await this.lockPatient(tx, workspaceId, patientId);
      if (!isPatientPortalOpen(patient.status)) throw patientClosed();
      if (!isAccessorAllowed(patient.portalAccessMode, accessorType)) throw accessModeNotAllowed();
      if (isReleasedEmail(email)) throw emailUnavailable();
      const accounts = await this.accounts(tx, workspaceId, patientId);
      const same = accounts.find((a) => a.email === email && a.accessorType === accessorType);
      if (accessorType === 'PATIENT') {
        const others = accounts.filter((a) => a.accessorType === 'PATIENT' && a.id !== same?.id);
        if (same ? !isLive(same) && others.some(isLive) : others.length) throw accountAlreadyExists();
      }
      if (same && isLive(same)) return this.viewOne(tx, workspaceId, patient, treats, same.id);

      let id = same?.id;
      if (id) {
        const { count } = await tx.patientPortalAccount.updateMany({ where: { id, workspaceId, patientId, isActive: false, pendingActivation: false }, data: await pendingAccountData(true) });
        if (!count) throw accountChanged();
      } else {
        // El correo es único en todo el sistema: si es de otra cuenta, el mensaje no dice de quién.
        if (await tx.patientPortalAccount.findFirst({ where: { email }, select: { id: true } })) throw emailUnavailable();
        const guardian = accessorType === 'GUARDIAN';
        ({ id } = await tx.patientPortalAccount.create({
          data: {
            workspaceId, patientId, email, accessorType, ...(await pendingAccountData(false)),
            guardianName: guardian ? dto.guardianName!.trim() : null, guardianRelationship: guardian ? dto.guardianRelationship?.trim() || null : null,
          },
          select: { id: true },
        }));
      }
      await this.audit(tx, workspaceId, actor, 'PORTAL_ACCOUNT_PREPARED', id, { patientId, accessorType, reopened: Boolean(same) });
      return this.viewOne(tx, workspaceId, patient, treats, id);
    });
  }

  /** Cambia el correo y cierra la cuenta hasta un código nuevo. Si alguien ha podido usarla, solo quien trata. */
  async changeEmail(workspaceId: string, actor: AuthUser, patientId: string, accountId: string, dto: ChangePortalAccountEmailDto) {
    await this.patientOrFail(this.prisma, workspaceId, patientId);
    await this.assertStaffOrTreating(workspaceId, actor, patientId, 'portal-account-email');
    const treats = await this.treats(workspaceId, actor, patientId);
    const email = normalizeEmail(dto.email);

    return this.write(workspaceId, actor, patientId, async (tx) => {
      // Mismo orden de bloqueos que el cierre de un proceso y la reserva: abajo se tocan solicitudes de cita.
      await lockPatientBooking(tx, workspaceId, patientId);
      const patient = await this.lockPatient(tx, workspaceId, patientId);
      const { account, accounts } = await this.accountOrFail(tx, workspaceId, patientId, accountId);
      const used = (await usedAccountIds(tx, workspaceId, patientId, accounts)).has(accountId);
      if (used && !(await this.access.lockTreating(tx, workspaceId, actor, patientId))) throw treatingOnly();
      if (!isPatientPortalOpen(patient.status)) throw patientClosed();
      if (!isAccessorAllowed(patient.portalAccessMode, account.accessorType)) throw accessModeNotAllowed();
      if (this.otherAccountInUse(account, accounts)) throw accountAlreadyExists();
      if (account.email === email) return this.viewOne(tx, workspaceId, patient, treats, accountId);
      if (isReleasedEmail(email) || (await tx.patientPortalAccount.findFirst({ where: { email, id: { not: accountId } }, select: { id: true } }))) throw emailUnavailable();

      const now = new Date();
      const { privacyNoticeVersion, privacyNoticeAcknowledgedAt, portalTermsVersion, portalTermsAcceptedAt } = account;
      const { count } = await tx.patientPortalAccount.updateMany({
        where: { id: accountId, workspaceId, patientId },
        // Puede ser otra persona: vuelve a leer y aceptar los textos. Lo aceptado antes queda en la auditoría.
        data: {
          ...(await pendingAccountData(used)), email, emailVerifiedAt: null,
          privacyNoticeVersion: null, privacyNoticeAcknowledgedAt: null, portalTermsVersion: null, portalTermsAcceptedAt: null,
        },
      });
      if (!count) throw accountChanged();
      await tx.portalActivationToken.updateMany({ where: { workspaceId, portalAccountId: accountId, usedAt: null, revokedAt: null }, data: { revokedAt: now } });
      // Sin acceso al portal no quedan solicitudes de cita pendientes, como al desactivarlo.
      if (account.isActive) await withdrawPendingRequestsOfPatient(tx, workspaceId, patientId, actor.sub, 'PORTAL_ACCOUNT_EMAIL_CHANGED', [accountId]);
      await this.audit(tx, workspaceId, actor, 'PORTAL_ACCOUNT_EMAIL_CHANGED', accountId, {
        patientId, accessorType: account.accessorType, used,
        previousNotices: {
          privacyNoticeVersion, privacyNoticeAcknowledgedAt: privacyNoticeAcknowledgedAt?.toISOString() ?? null,
          portalTermsVersion, portalTermsAcceptedAt: portalTermsAcceptedAt?.toISOString() ?? null,
        },
      });
      await notifyOtherTreatingProfessionals(tx, { workspaceId, patientId, actorId: actor.sub, what: 'ha cambiado el correo de acceso al portal', eventKey: `portal-email:${randomUUID()}`, now });
      return this.viewOne(tx, workspaceId, patient, treats, accountId);
    });
  }

  /**
   * Código para que el paciente elija su contraseña: activar, reactivar o restablecer. Solo quien trata, y
   * solo si la cuenta sigue teniendo el correo que ha comprobado con el paciente.
   */
  async issueCode(workspaceId: string, actor: AuthUser, patientId: string, accountId: string, dto: PortalActivationCodeDto) {
    await this.patientOrFail(this.prisma, workspaceId, patientId);
    await this.assertTreating(workspaceId, actor, patientId, 'portal-activation-code');

    return this.write(workspaceId, actor, patientId, async (tx) => {
      const patient = await this.lockPatient(tx, workspaceId, patientId);
      // Otra vez, con el proceso bloqueado: si se está pausando o cerrando a la vez, no hay código.
      if (!(await this.access.lockTreating(tx, workspaceId, actor, patientId))) throw treatingOnly();
      const { account, accounts } = await this.accountOrFail(tx, workspaceId, patientId, accountId);
      const { accessorType } = account;
      if (!isPatientPortalOpen(patient.status)) throw patientClosed();
      if (!isAccessorAllowed(patient.portalAccessMode, accessorType)) throw accessModeNotAllowed();
      if (accessorType === 'GUARDIAN' && !guardianActivationOpen(patient)) throw guardianNotAvailable();
      if (this.otherAccountInUse(account, accounts)) throw accountAlreadyExists();
      if (account.email !== normalizeEmail(dto.email)) throw accountChanged();
      if (isReleasedEmail(account.email)) throw emailUnavailable();

      const purpose = account.isActive ? 'RESET' as const : account.pendingActivation ? 'ACTIVATE' as const : 'REACTIVATE' as const;
      if (purpose === 'REACTIVATE') {
        const { count } = await tx.patientPortalAccount.updateMany({ where: { id: accountId, workspaceId, patientId, isActive: false, pendingActivation: false }, data: await pendingAccountData(true) });
        if (!count) throw accountChanged();
      }
      const issued = await PortalActivationService.issue(tx, { workspaceId, patientId, portalAccountId: accountId, actorId: actor.sub, purposeLabel: PURPOSE_LABEL[purpose] });
      await this.audit(tx, workspaceId, actor, 'PORTAL_ACTIVATION_LINK_ISSUED', accountId, { patientId, accessorType, purpose, activationTokenId: issued.activationTokenId, expiresAt: issued.activation.expiresAt.toISOString() });
      return { portalAccountId: accountId, purpose, activation: issued.activation };
    });
  }

  /** Desactiva todas las cuentas del paciente y anula sus códigos. Las sesiones abiertas caen al momento. */
  async disable(workspaceId: string, actor: AuthUser, patientId: string) {
    await this.patientOrFail(this.prisma, workspaceId, patientId, true);
    await this.assertStaffOrTreating(workspaceId, actor, patientId, 'portal-account-disable');
    await this.prisma.$transaction(async (tx) => {
      await tx.patient.updateMany({ where: { id: patientId, workspaceId }, data: { updatedAt: new Date() } });
      const result = await tx.patientPortalAccount.updateMany({ where: { patientId, workspaceId }, data: { isActive: false, pendingActivation: false } });
      if (!result.count) throw new NotFoundException('Este paciente no tiene cuenta de portal');
      await PortalActivationService.revokeForPatient(tx, workspaceId, patientId);
      // Criterio 22 de la reserva desde el portal: sin portal no quedan solicitudes pendientes.
      await withdrawPendingRequestsOfPatient(tx, workspaceId, patientId, actor.sub, 'PORTAL_ACCOUNT_DISABLED');
      await tx.auditLog.create({ data: { workspaceId, actorId: actor.sub, action: 'PORTAL_ACCOUNT_DISABLED', entityType: 'PatientPortalAccount', entityId: patientId, metadata: { patientId } } });
    });
    return { ok: true };
  }

  // ------------------------------------------------------------------ permisos
  /** OWNER, ADMIN y ASSISTANT con cualquier paciente del espacio; los demás, solo si lo tratan. */
  private async assertStaffOrTreating(workspaceId: string, actor: AuthUser, patientId: string, resource: string) {
    assertStaffRole(actor);
    if (['OWNER', 'ADMIN', 'ASSISTANT'].includes(actor.role)) return;
    await this.assertTreating(workspaceId, actor, patientId, resource);
  }

  /** assertTreating audita la denegación; aquí solo se cambia el mensaje por el del portal. */
  private async assertTreating(workspaceId: string, actor: AuthUser, patientId: string, resource: string) {
    try {
      await this.access.assertTreating(workspaceId, actor, patientId, resource);
    } catch (error) {
      throw error instanceof ForbiddenException ? treatingOnly() : error;
    }
  }

  /** Solo para decir en la respuesta qué puede hacer quien pregunta: no audita. */
  private async treats(workspaceId: string, actor: AuthUser, patientId: string) {
    return (await this.access.resolveScope(workspaceId, actor, patientId))?.level === 'TREATING';
  }

  /** Transacción que audita, fuera de ella porque se deshace, las denegaciones por permiso o por modo de acceso. */
  private async write<T>(workspaceId: string, actor: AuthUser, patientId: string, run: (tx: Tx) => Promise<T>): Promise<T> {
    try {
      return await this.prisma.$transaction(run);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') throw emailUnavailable();
      const code = errorCode(error);
      if (code === 'PORTAL_TREATING_ONLY') await this.access.auditDenied(workspaceId, actor, 'portal-account', actor.role === 'ASSISTANT' ? 'ROLE' : 'NO_PROCESS', patientId);
      if (code === 'PORTAL_ACCESS_MODE_NOT_ALLOWED') {
        await this.prisma.auditLog.create({ data: { workspaceId, actorId: actor.sub, action: 'PORTAL_ACCOUNT_ENABLE_REJECTED', entityType: 'Patient', entityId: patientId, metadata: { patientId, reason: 'ACCESS_MODE_NOT_ALLOWED' } } });
      }
      throw error;
    }
  }

  // ------------------------------------------------------------------ datos
  private async patientOrFail(db: Pick<Tx, 'patient'>, workspaceId: string, patientId: string, includeDeleted = false): Promise<Patient> {
    const patient = await db.patient.findFirst({ where: { id: patientId, workspaceId, ...(includeDeleted ? {} : { deletedAt: null }) }, select: PATIENT_SELECT });
    if (!patient) throw new NotFoundException('Paciente no encontrado');
    return patient;
  }

  /** Bloquea la fila del paciente hasta el fin de la transacción y la lee ya bloqueada. */
  private async lockPatient(tx: Tx, workspaceId: string, patientId: string): Promise<Patient> {
    await tx.patient.updateMany({ where: { id: patientId, workspaceId, deletedAt: null }, data: { updatedAt: new Date() } });
    return this.patientOrFail(tx, workspaceId, patientId);
  }

  private accounts(db: Pick<Tx, 'patientPortalAccount'>, workspaceId: string, patientId: string): Promise<Account[]> {
    return db.patientPortalAccount.findMany({ where: { patientId, workspaceId }, orderBy: [{ accessorType: 'asc' }, { createdAt: 'asc' }], select: ACCOUNT_SELECT });
  }

  private async accountOrFail(tx: Tx, workspaceId: string, patientId: string, accountId: string) {
    const accounts = await this.accounts(tx, workspaceId, patientId);
    const account = accounts.find((a) => a.id === accountId);
    if (!account) throw new NotFoundException('Cuenta de portal no encontrada');
    return { account, accounts };
  }

  /** Está desactivada y el paciente ya tiene otra propia viva: abrirla dejaría dos. */
  private otherAccountInUse(account: Account, accounts: Account[]) {
    return account.accessorType === 'PATIENT' && !isLive(account) && accounts.some((a) => a.id !== account.id && a.accessorType === 'PATIENT' && isLive(a));
  }

  private audit(tx: Tx, workspaceId: string, actor: AuthUser, action: string, entityId: string, metadata: Prisma.InputJsonObject) {
    return tx.auditLog.create({ data: { workspaceId, actorId: actor.sub, action, entityType: 'PatientPortalAccount', entityId, metadata } });
  }

  private async viewOne(tx: Tx, workspaceId: string, patient: Patient, treats: boolean, accountId: string) {
    return (await this.view(tx, workspaceId, patient, treats)).find((a) => a.id === accountId)!;
  }

  private async view(db: Pick<Tx, 'patientPortalAccount' | 'portalActivationToken'>, workspaceId: string, patient: Patient, treats: boolean) {
    const accounts = await this.accounts(db, workspaceId, patient.id);
    const used = await usedAccountIds(db, workspaceId, patient.id, accounts);
    const codes = await db.portalActivationToken.findMany({ where: { workspaceId, patientId: patient.id, usedAt: null, revokedAt: null, expiresAt: { gt: new Date() } }, select: { portalAccountId: true, expiresAt: true } });
    const codeBlock = (account: Account) => {
      if (!isPatientPortalOpen(patient.status)) return 'PATIENT_CLOSED' as const;
      if (!isAccessorAllowed(patient.portalAccessMode, account.accessorType)) return 'ACCESS_MODE' as const;
      if (account.accessorType === 'GUARDIAN' && !guardianActivationOpen(patient)) return 'GUARDIAN_NOT_AVAILABLE' as const;
      if (this.otherAccountInUse(account, accounts)) return 'OTHER_ACCOUNT' as const;
      if (isReleasedEmail(account.email)) return 'EMAIL_RELEASED' as const;
      return treats ? null : 'NOT_TREATING' as const;
    };
    return accounts.map((account) => {
      const codeBlockedReason = codeBlock(account);
      const emailLocked = codeBlockedReason === 'PATIENT_CLOSED' || codeBlockedReason === 'ACCESS_MODE' || codeBlockedReason === 'OTHER_ACCOUNT';
      return {
        id: account.id, email: account.email, accessorType: account.accessorType, guardianName: account.guardianName, guardianRelationship: account.guardianRelationship,
        status: account.isActive ? 'ACTIVE' as const : account.pendingActivation ? 'PENDING' as const : 'DISABLED' as const,
        used: used.has(account.id), canIssueCode: codeBlockedReason === null, codeBlockedReason,
        canChangeEmail: !emailLocked && (treats || !used.has(account.id)),
        codeExpiresAt: codes.find((c) => c.portalAccountId === account.id)?.expiresAt ?? null,
        lastLoginAt: account.lastLoginAt, createdAt: account.createdAt, isActive: account.isActive, pendingActivation: account.pendingActivation,
        emailVerifiedAt: account.emailVerifiedAt, mustChangePassword: account.mustChangePassword,
      };
    });
  }
}
