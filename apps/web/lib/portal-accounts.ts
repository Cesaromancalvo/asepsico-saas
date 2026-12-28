import type {
  ChangePortalAccountEmailBody, PortalAccountContract, PortalAccountErrorCode, PortalActivationCodeBody, PortalActivationCodeResult, PreparePortalAccountBody,
} from '@asepsico/contracts';
import { api, ApiError } from './api';
import { isUnconfirmed } from './clinical-history';

/*
 * Cuentas del portal vistas por el equipo (contrato: packages/contracts/src/portal-account.ts). Qué puede
 * hacer cada persona lo dice la API en cada cuenta (`canIssueCode`, `canChangeEmail`): aquí no se repite la
 * regla. Nadie del equipo elige ni ve una contraseña.
 */

const seg = encodeURIComponent;
const base = (patientId: string) => `/patients/${seg(patientId)}`;

export const listPortalAccounts = (patientId: string) => api<PortalAccountContract[]>(`${base(patientId)}/portal-accounts`);

export const preparePortalAccount = (patientId: string, body: PreparePortalAccountBody) =>
  api<PortalAccountContract>(`${base(patientId)}/portal-account`, { method: 'POST', body: JSON.stringify(body) });

export const changePortalEmail = (patientId: string, accountId: string, body: ChangePortalAccountEmailBody) =>
  api<PortalAccountContract>(`${base(patientId)}/portal-accounts/${seg(accountId)}/email`, { method: 'PATCH', body: JSON.stringify(body) });

/** `email`: el que se ha comprobado en pantalla con el paciente. El código llega UNA vez y solo a quien trata al paciente. Vive en memoria mientras se enseña: nunca se guarda ni se registra. */
export const issueActivationCode = (patientId: string, accountId: string, body: PortalActivationCodeBody) =>
  api<PortalActivationCodeResult>(`${base(patientId)}/portal-accounts/${seg(accountId)}/activation-code`, { method: 'POST', body: JSON.stringify(body) });

/** El correo (u otro dato) ya no es el que se comprobó: no hay código hasta volver a comprobarlo. */
export const isAccountChanged = (err: unknown) => err instanceof ApiError && err.code === 'PORTAL_ACCOUNT_CHANGED';

export const disablePortalAccounts = (patientId: string) => api<{ ok: true }>(`${base(patientId)}/portal-account`, { method: 'DELETE' });

const KNOWN_CODES: readonly PortalAccountErrorCode[] = [
  'PORTAL_TREATING_ONLY', 'PORTAL_ACCOUNT_ALREADY_EXISTS', 'PORTAL_EMAIL_UNAVAILABLE', 'PORTAL_ACCESS_MODE_NOT_ALLOWED', 'PORTAL_PATIENT_CLOSED', 'PORTAL_GUARDIAN_NOT_AVAILABLE',
];

/** Texto para el equipo. Los de la API con código conocido se enseñan tal cual; los técnicos, no. */
export function portalAccountError(err: unknown, failed: string): string {
  if (isUnconfirmed(err)) return 'No hemos podido confirmar el cambio. Comprueba la conexión y vuelve a intentarlo.';
  if (isAccountChanged(err)) return 'Esta cuenta ha cambiado mientras tanto. Comprueba otra vez el correo con el paciente antes de seguir.';
  const error = err as ApiError;
  if (error.message && (KNOWN_CODES.includes(error.code as PortalAccountErrorCode) || (!Array.isArray(error.body.message) && error.status !== 400))) return error.message;
  return failed;
}
