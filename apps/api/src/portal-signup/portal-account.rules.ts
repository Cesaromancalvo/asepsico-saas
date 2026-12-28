import { BadRequestException, ConflictException, ForbiddenException, HttpException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import * as bcrypt from 'bcryptjs';
import { randomBytes } from 'crypto';
import { patientInitials, ROLE_LABELS } from '../exceptional-access/exceptional-access.policy';
import { PORTAL_CLINIC_NOTICE_VERSION, PORTAL_SIGNUP_NOTICE_VERSIONS } from './portal-signup.config';

/** Reglas comunes de las cuentas del portal (packages/contracts/src/portal-account.ts). */
type Tx = Prisma.TransactionClient;

const error = (type: new (body: object) => HttpException, statusCode: number, code: string, message: string) => new type({ statusCode, code, message });
export const treatingOnly = () => error(ForbiddenException, 403, 'PORTAL_TREATING_ONLY', 'Solo puede hacerlo el profesional que trata a este paciente');
export const accountAlreadyExists = () => error(ConflictException, 409, 'PORTAL_ACCOUNT_ALREADY_EXISTS', 'Este paciente ya tiene cuenta de portal. Continúa por esa cuenta; si el correo no es correcto, cámbialo en ella.');
export const emailUnavailable = () => error(BadRequestException, 400, 'PORTAL_EMAIL_UNAVAILABLE', 'Ese correo no puede usarse para esta cuenta de portal; indica otro correo');
export const accessModeNotAllowed = () => error(BadRequestException, 400, 'PORTAL_ACCESS_MODE_NOT_ALLOWED', 'El modo de acceso al portal de este paciente no admite esa cuenta');
export const patientClosed = () => error(BadRequestException, 400, 'PORTAL_PATIENT_CLOSED', 'No se puede dar acceso al portal de un paciente archivado o con los datos bloqueados');
export const guardianNotAvailable = () => error(ConflictException, 409, 'PORTAL_GUARDIAN_NOT_AVAILABLE', 'Las cuentas de tutor todavía no se pueden activar');
export const accountChanged = () => error(ConflictException, 409, 'PORTAL_ACCOUNT_CHANGED', 'La cuenta ha cambiado; recarga y vuelve a intentarlo');
export const noticesRequired = () => error(BadRequestException, 400, 'PORTAL_NOTICES_REQUIRED', 'Lee la información y acepta las normas de uso del portal para continuar');

export const errorCode = (e: unknown): string | undefined => (e instanceof HttpException ? (e.getResponse() as { code?: string })?.code : undefined);

/**
 * Las cuentas de tutor no se activan con datos reales hasta que haya una información propia para ellos,
 * revisada por un abogado. Solo con pacientes de ejemplo del entorno de demostración. Único sitio que lo decide.
 */
export function guardianActivationOpen(patient: { isDemo?: boolean | null }, env: NodeJS.ProcessEnv = process.env): boolean {
  return patient.isDemo === true && env.DEMO_ENVIRONMENT === 'true';
}

/**
 * Cuenta a la espera de un código: sin acceso y sin contraseña que nadie conozca. En una pendiente,
 * `mustChangePassword` recuerda que alguien pudo entrar antes con ella (ver usedAccountIds).
 */
export async function pendingAccountData(used: boolean) {
  return {
    passwordHash: await bcrypt.hash(randomBytes(32).toString('base64url'), 10),
    isActive: false, pendingActivation: true, mustChangePassword: used, failedLoginAttempts: 0, lockedUntil: null,
  };
}

type AccountState = { id: string; pendingActivation: boolean; mustChangePassword: boolean; lastLoginAt?: Date | null };

/**
 * Cuentas con las que alguien ha podido entrar alguna vez. Ante la duda, sí: solo deja de contar una
 * pendiente que nunca se abrió, sin accesos ni códigos canjeados.
 */
export async function usedAccountIds(db: Pick<Tx, 'portalActivationToken'>, workspaceId: string, patientId: string, accounts: AccountState[]): Promise<Set<string>> {
  const redeemed = await db.portalActivationToken.findMany({ where: { workspaceId, patientId, usedAt: { not: null } }, select: { portalAccountId: true } });
  const withCode = new Set(redeemed.map((t) => t.portalAccountId));
  return new Set(accounts.filter((a) => !a.pendingActivation || a.mustChangePassword || a.lastLoginAt || withCode.has(a.id)).map((a) => a.id));
}

type NoticeState = { accessorType: string; privacyNoticeVersion?: string | null; portalTermsVersion?: string | null };

/**
 * Textos que faltan por aceptar antes de elegir contraseña. null solo si consta la versión vigente. Un tutor
 * no acepta los del paciente: no se le muestran ni se registra nada (y su cuenta no se activa con datos reales).
 */
export function pendingNotices(account: NoticeState): { privacyNoticeVersion: string; portalTermsVersion: string } | null {
  if (account.accessorType !== 'PATIENT') return null;
  const { privacyNotice, portalTerms: portalTermsVersion } = PORTAL_SIGNUP_NOTICE_VERSIONS;
  const accepted = account.privacyNoticeVersion ?? '';
  if ((accepted === privacyNotice || accepted === PORTAL_CLINIC_NOTICE_VERSION) && account.portalTermsVersion === portalTermsVersion) return null;
  return { privacyNoticeVersion: accepted.startsWith('portal-alta-qr-') ? privacyNotice : PORTAL_CLINIC_NOTICE_VERSION, portalTermsVersion };
}

/**
 * Avisos en la app, en la misma transacción que el código o el cambio de correo: si fallan, no hay ni una
 * cosa ni la otra. A los demás profesionales con proceso ACTIVO: quién, qué y cuándo, sin nada clínico.
 */
export async function notifyOtherTreatingProfessionals(tx: Tx, input: { workspaceId: string; patientId: string; actorId: string; what: string; eventKey: string; now: Date }) {
  const { workspaceId, patientId, actorId, now } = input;
  const processes = await tx.clinicalProcess.findMany({ where: { workspaceId, patientId, status: 'ACTIVE', therapistId: { not: actorId } }, select: { therapistId: true } });
  const ids = [...new Set(processes.map((p) => p.therapistId))];
  if (!ids.length) return;
  const members = await tx.workspaceMember.findMany({ where: { workspaceId, userId: { in: [...ids, actorId] }, status: 'ACTIVE' }, select: { userId: true, role: true } });
  const recipients = ids.filter((id) => members.some((m) => m.userId === id));
  if (!recipients.length) return;
  const actor = await tx.user.findFirst({ where: { id: actorId }, select: { firstName: true, lastName: true } });
  const patient = await tx.patient.findFirst({ where: { id: patientId, workspaceId }, select: { firstName: true, lastName: true } });
  const role = ROLE_LABELS[members.find((m) => m.userId === actorId)?.role ?? ''];
  const who = `${actor ? `${actor.firstName} ${actor.lastName}`.trim() : 'Un miembro de la consulta'}${role ? ` (${role})` : ''}`;
  await tx.notification.createMany({
    data: recipients.map((userId) => ({
      workspaceId, audience: 'PROFESSIONAL' as const, userId, type: 'CLINICAL_ACCESS_NOTICE' as const,
      title: 'Acceso al portal de un paciente que tratas',
      body: `${who} ${input.what} de ${patientInitials(patient ?? {}).replace(/\.$/, '')}. Si no lo esperabas, coméntalo con esa persona.`,
      actionUrl: `/patients/${patientId}`, status: 'SENT' as const, scheduledAt: now, sentAt: now, dedupeKey: `${input.eventKey}:${userId}`,
    })),
  });
}

/** Aviso neutro en el portal del paciente cuando se genera un código. */
export async function notifyPatientOfCode(tx: Tx, input: { workspaceId: string; patientId: string; eventKey: string; now: Date }) {
  await tx.notification.create({
    data: {
      workspaceId: input.workspaceId, audience: 'PATIENT', patientId: input.patientId, type: 'SYSTEM', title: 'Código de acceso al portal',
      body: 'Tu consulta ha generado un código de acceso para tu cuenta. Si no lo esperabas, pregúntales.',
      status: 'SENT', scheduledAt: input.now, sentAt: input.now, dedupeKey: `${input.eventKey}:patient`,
    },
  });
}
