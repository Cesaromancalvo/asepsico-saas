// Alta en el portal con el QR fijo del profesional (docs/producto/whatsapp-y-alta-qr.md, Parte B
// rediseñada el 18/10/2026). Contrato entre apps/api (módulo portal-signup) y apps/web.

/** GET /portal-intake-links/:professionalId y POST .../rotate (":professionalId" puede ser "me"). */
export interface PortalIntakeLinkContract {
  professionalId: string;
  exists?: boolean;
  isActive: boolean;
  rotatedAt: string | null;
  /** Token del QR (43 caracteres). null si está desactivado. Recomendado en el fragmento: /portal/alta#t=<token>. */
  token: string | null;
}

/** POST /public/portal-signup/requests (público, 202). Las casillas se muestran desmarcadas. */
export interface PortalSignupRequestBody {
  token: string;
  firstName: string;
  lastName: string;
  email: string;
  phone?: string;
  /** AAAA-MM-DD, obligatoria. Por debajo de la edad mínima (18 en el piloto) → 400 PORTAL_SIGNUP_MIN_AGE. */
  birthDate: string;
  /** "He leído la información sobre cómo se tratan mis datos." Acuse de lectura, no consentimiento. */
  privacyNoticeAcknowledged: true;
  /** "Acepto las normas de uso del portal." */
  portalTermsAccepted: true;
  privacyNoticeVersion: string;
  portalTermsVersion: string;
}

/** Respuesta única del envío público (no revela si el QR existe ni de quién es). */
export interface PortalSignupAcceptedResponse { ok: true; message: string }

/** GET /portal-signup-requests: solicitudes PENDIENTES (descifradas para quien revisa). */
export interface PortalSignupRequestContract {
  id: string;
  professionalId: string;
  firstName: string;
  lastName: string;
  email: string;
  phone: string | null;
  birthDate: string;
  createdAt: string;
  expiresAt: string;
  /** El profesional destinatario ya no está en la consulta (baja). Solo OWNER/ADMIN reciben estas solicitudes. */
  professionalRemoved?: boolean;
}

/** @deprecated Forma anterior, con el código siempre presente: ver PortalSignupDecisionContract y PortalActivationCodeResult (portal-account.ts). */
export interface PortalSignupAcceptedContract {
  patientId?: string;
  portalAccountId: string;
  /** Se muestra UNA vez a la consulta (QR o enlace) para que el paciente ponga su contraseña. Caduca en 1 hora. */
  activation: { token: string; expiresAt: string; delivery: 'IN_PERSON_ONLY' };
}

/**
 * Avisos al vincular (409 PORTAL_SIGNUP_CONFIRMATION_REQUIRED con warnings). Se reenvían en confirmWarnings tras
 * comprobar la identidad en persona. PORTAL_PREVIOUSLY_DISABLED ya no se devuelve: es un 409
 * PORTAL_ACCOUNT_ALREADY_EXISTS (ver portal-account.ts).
 */
export type PortalSignupLinkWarning = 'EMAIL_MISMATCH' | 'PHONE_MISMATCH' | 'PORTAL_PREVIOUSLY_DISABLED';
export interface PortalSignupLinkBody { patientId: string; confirmWarnings?: PortalSignupLinkWarning[] }

/** POST /portal-signup-requests/bulk-reject (1 a 100 ids). */
export interface PortalSignupBulkRejectBody { requestIds: string[] }
export interface PortalSignupBulkRejectResult { rejected: number; notFound: number }

/** @deprecated Sin los textos del portal: ver PortalActivateAccountBody (portal-account.ts). */
export interface PortalActivationBody { token: string; password: string }

export type PortalSignupErrorCode =
  | 'PORTAL_SIGNUP_MIN_AGE'
  | 'PORTAL_SIGNUP_MANUAL_IN_PERSON'
  | 'PORTAL_SIGNUP_IDENTITY_MISMATCH'
  | 'PORTAL_SIGNUP_CONFIRMATION_REQUIRED'
  | 'PORTAL_ACCOUNT_ALREADY_EXISTS'
  | 'PORTAL_ACTIVATION_INVALID';
