import { BadRequestException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import * as bcrypt from 'bcryptjs';
import { PrismaService } from '../database/prisma.service';
import { isAccessorAllowed, isPatientPortalOpen } from '../portal/portal-access-mode.util';
import { ActivatePortalAccountDto } from './dto/portal-signup.dto';
import { guardianActivationOpen, noticesRequired, notifyOtherTreatingProfessionals, notifyPatientOfCode, pendingNotices } from './portal-account.rules';
import { ACTIVATION_INVALID_MESSAGE, ACTIVATION_TTL_MS, generateToken, hashToken } from './portal-signup.config';

type Tx = Prisma.TransactionClient;

const invalid = () => new BadRequestException({ statusCode: 400, code: 'PORTAL_ACTIVATION_INVALID', message: ACTIVATION_INVALID_MESSAGE });

/**
 * Código con el que el paciente elige su contraseña: activar, reactivar o restablecer. Un solo uso, caduca
 * en 1 hora, solo se guarda su hash y emitir otro anula los anteriores. Lo muestra en pantalla quien trata
 * al paciente (PortalAccountsService y SignupRequestsService lo comprueban): no hay ningún envío.
 */
@Injectable()
export class PortalActivationService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Dentro de la transacción del llamante, que ya ha comprobado que trata al paciente y que audita. Avisa a
   * los demás profesionales y al paciente. Devuelve el código en claro UNA vez.
   */
  static async issue(tx: Tx, params: { workspaceId: string; patientId: string; portalAccountId: string; actorId: string; purposeLabel: string }) {
    const { workspaceId, patientId, portalAccountId, actorId } = params;
    const now = new Date();
    await tx.portalActivationToken.updateMany({
      where: { workspaceId, portalAccountId, usedAt: null, revokedAt: null },
      data: { revokedAt: now },
    });
    const token = generateToken();
    const expiresAt = new Date(now.getTime() + ACTIVATION_TTL_MS);
    const row = await tx.portalActivationToken.create({
      data: { workspaceId, patientId, portalAccountId, tokenHash: hashToken(token), expiresAt, createdById: actorId },
      select: { id: true },
    });
    const eventKey = `portal-code:${row.id}`;
    await notifyOtherTreatingProfessionals(tx, { workspaceId, patientId, actorId, what: `ha dado un código para ${params.purposeLabel} la cuenta del portal`, eventKey, now });
    await notifyPatientOfCode(tx, { workspaceId, patientId, eventKey, now });
    return { activationTokenId: row.id, activation: { token, expiresAt, delivery: 'IN_PERSON_ONLY' as const } };
  }

  /** Revoca los enlaces vivos de un paciente (al desactivar su portal). */
  static async revokeForPatient(tx: Tx, workspaceId: string, patientId: string) {
    await tx.portalActivationToken.updateMany({
      where: { workspaceId, patientId, usedAt: null, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  /** Endpoint público: qué cuenta abre el código. No lo gasta; si no vale, el mismo error que al canjearlo. */
  async info(rawToken: string) {
    const { account } = await this.redeemable(this.prisma, rawToken);
    return { email: account.email, accessorType: account.accessorType, isReset: account.isActive, notices: pendingNotices(account) };
  }

  /**
   * Endpoint público: el paciente (o su tutor) pone su contraseña. Con la fila del paciente bloqueada, el
   * código se consume con las mismas condiciones en el WHERE: dos canjes simultáneos → solo uno prospera.
   * Al cambiar la contraseña caen las sesiones anteriores (PortalGuard compara su huella).
   */
  async redeem(dto: ActivatePortalAccountDto) {
    const passwordHash = await bcrypt.hash(dto.password, 12);
    return this.prisma.$transaction(async (tx) => {
      const now = new Date();
      const { token, account } = await this.redeemable(tx, dto.token, true);
      const { workspaceId, patientId } = token;

      const notices = pendingNotices(account);
      const accepted = dto.privacyNoticeAcknowledged === true && dto.portalTermsAccepted === true
        && dto.privacyNoticeVersion === notices?.privacyNoticeVersion && dto.portalTermsVersion === notices?.portalTermsVersion;
      if (notices && !accepted) throw noticesRequired();

      const consumed = await tx.portalActivationToken.updateMany({ where: { id: token.id, workspaceId, usedAt: null, revokedAt: null, expiresAt: { gt: now } }, data: { usedAt: now } });
      if (!consumed.count) throw invalid();
      const { count } = await tx.patientPortalAccount.updateMany({
        where: { id: account.id, workspaceId, patientId, isActive: account.isActive, pendingActivation: account.pendingActivation },
        data: {
          passwordHash, pendingActivation: false, isActive: true, mustChangePassword: false, failedLoginAttempts: 0, lockedUntil: null,
          ...(notices ? { ...notices, privacyNoticeAcknowledgedAt: now, portalTermsAcceptedAt: now } : {}),
        },
      });
      if (!count) throw invalid();
      await tx.auditLog.create({
        data: {
          workspaceId, actorId: null, action: account.isActive ? 'PORTAL_PASSWORD_RESET' : 'PORTAL_ACCOUNT_ACTIVATED', entityType: 'PatientPortalAccount', entityId: account.id,
          metadata: { patientId, accessorType: account.accessorType, activationTokenId: token.id },
        },
      });
      return { ok: true };
    });
  }

  /**
   * Código vigente y cuenta que abre. Usado, caducado, anulado, inexistente, con el paciente cerrado o con un
   * modo de acceso que no admite esa cuenta → el mismo 400. Con `lock`, bloquea antes la fila del paciente.
   */
  private async redeemable(db: Pick<Tx, 'portalActivationToken' | 'patient' | 'patientPortalAccount'>, rawToken: string, lock = false) {
    const token = await db.portalActivationToken.findFirst({
      where: { tokenHash: hashToken(rawToken), usedAt: null, revokedAt: null, expiresAt: { gt: new Date() } },
      select: { id: true, workspaceId: true, patientId: true, portalAccountId: true },
    });
    if (!token) throw invalid();
    const { workspaceId, patientId } = token;
    if (lock) await db.patient.updateMany({ where: { id: patientId, workspaceId }, data: { updatedAt: new Date() } });
    const patient = await db.patient.findFirst({ where: { id: patientId, workspaceId, deletedAt: null }, select: { status: true, portalAccessMode: true, isDemo: true } });
    const account = await db.patientPortalAccount.findFirst({
      where: { id: token.portalAccountId, workspaceId, patientId, OR: [{ isActive: true }, { pendingActivation: true }] },
      select: { id: true, email: true, accessorType: true, isActive: true, pendingActivation: true, privacyNoticeVersion: true, portalTermsVersion: true },
    });
    if (
      !patient || !account || !isPatientPortalOpen(patient.status) || !isAccessorAllowed(patient.portalAccessMode, account.accessorType) ||
      (account.accessorType === 'GUARDIAN' && !guardianActivationOpen(patient))
    ) throw invalid();
    return { token, account };
  }
}
