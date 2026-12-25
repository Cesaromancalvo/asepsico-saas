// Cuentas del portal del paciente: preparar la cuenta, corregir su correo y dar el código con el que el
// paciente (o su tutor) elige su contraseña. Contrato entre apps/api (módulo portal-signup) y apps/web.
//
// Regla: el código solo lo recibe quien trata al paciente (proceso ACTIVO). El resto del equipo prepara,
// corrige antes del primer uso y desactiva. Nadie del equipo elige ni ve una contraseña.

export type PortalAccessorType = 'PATIENT' | 'GUARDIAN';

/**
 * PENDING: preparada, sin contraseña; falta que el paciente use un código. ACTIVE: puede entrar.
 * DISABLED: acceso desactivado; se reactiva preparándola otra vez o dando un código.
 */
export type PortalAccountStatus = 'PENDING' | 'ACTIVE' | 'DISABLED';

/**
 * Por qué quien pregunta no puede dar el código. Si hay varios motivos, el primero de esta lista.
 * PATIENT_CLOSED: paciente archivado o con los datos bloqueados. ACCESS_MODE: el modo de acceso del paciente
 * no admite esa cuenta. GUARDIAN_NOT_AVAILABLE: las cuentas de tutor aún no se pueden activar, salvo las de
 * pacientes de ejemplo en el entorno de demostración. OTHER_ACCOUNT: está desactivada y el paciente ya usa
 * otra. EMAIL_RELEASED: su correo se liberó; antes hay que ponerle uno nuevo. NOT_TREATING: no lo trata, o su
 * proceso está en pausa o cerrado.
 */
export type PortalCodeBlockedReason = 'PATIENT_CLOSED' | 'ACCESS_MODE' | 'GUARDIAN_NOT_AVAILABLE' | 'OTHER_ACCOUNT' | 'EMAIL_RELEASED' | 'NOT_TREATING';

/**
 * GET /patients/:patientId/portal-accounts → PortalAccountContract[] (OWNER, ADMIN, ASSISTANT, o quien trata;
 * a otro THERAPIST, 403). Es también la respuesta de preparar y de cambiar el correo. Fechas ISO. Consultar
 * la lista no audita denegaciones aunque los permisos salgan en false; un 403 al actuar, sí.
 */
export interface PortalAccountContract {
  id: string;
  email: string;
  accessorType: PortalAccessorType;
  guardianName: string | null;
  guardianRelationship: string | null;
  status: PortalAccountStatus;
  /**
   * Alguien ha podido entrar con ella alguna vez, aunque ahora esté PENDING; si no se sabe (p. ej. una cuenta
   * DISABLED), true. Su correo solo lo cambia quien trata.
   */
  used: boolean;
  /** Lo que puede hacer QUIEN PREGUNTA. La API lo vuelve a comprobar en cada acción. */
  canIssueCode: boolean;
  /** null si, y solo si, canIssueCode es true. */
  codeBlockedReason: PortalCodeBlockedReason | null;
  canChangeEmail: boolean;
  /** Caducidad del código vigente sin usar; null si no hay ninguno. Nunca se devuelve el código. */
  codeExpiresAt: string | null;
  lastLoginAt: string | null;
  createdAt: string;
  // Campos anteriores, para la web ya publicada.
  isActive: boolean;
  pendingActivation: boolean;
  emailVerifiedAt: string | null;
  mustChangePassword: boolean;
}

/**
 * POST /patients/:patientId/portal-account (OWNER, ADMIN, ASSISTANT, o quien trata) → PortalAccountContract.
 * Deja la cuenta PENDING; no devuelve código. Con el mismo correo es repetible: una cuenta PENDING o ACTIVE
 * se devuelve sin cambios y una DISABLED vuelve a PENDING. Cualquier otro campo, como una contraseña → 400.
 * Si el paciente ya tiene cuenta propia con otro correo → 409 PORTAL_ACCOUNT_ALREADY_EXISTS: se cambia el
 * correo de esa. Cada tutor tiene la suya.
 */
export interface PreparePortalAccountBody {
  email: string;
  /** Por defecto PATIENT. */
  accessorType?: PortalAccessorType;
  /** Obligatorio si accessorType es GUARDIAN; en otro caso no se admite. */
  guardianName?: string;
  guardianRelationship?: string;
}

/**
 * PATCH /patients/:patientId/portal-accounts/:accountId/email → PortalAccountContract.
 * Sin usar: OWNER, ADMIN, ASSISTANT, o quien trata. Ya usada: solo quien trata (403 PORTAL_TREATING_ONLY).
 * Cierra la cuenta al momento, también en sesiones abiertas: queda PENDING, sin contraseña ni códigos
 * vigentes. Con el mismo correo no cambia nada. Avisa a los demás profesionales que tratan al paciente.
 */
export interface ChangePortalAccountEmailBody { email: string }

/** ACTIVATE: primera contraseña. REACTIVATE: el acceso estaba desactivado. RESET: contraseña nueva; la anterior vale hasta que se usa el código, y entonces se cierran las sesiones abiertas. */
export type PortalCodePurpose = 'ACTIVATE' | 'REACTIVATE' | 'RESET';

/**
 * Código de un solo uso. Se muestra UNA vez, en persona o en pantalla compartida: enlace
 * /portal/activar/#t=<token>. Caduca en 1 hora y pedir otro anula el anterior.
 */
export interface PortalActivationCode { token: string; expiresAt: string; delivery: 'IN_PERSON_ONLY' }

/**
 * POST /patients/:patientId/portal-accounts/:accountId/activation-code (solo quien trata). `email` es el correo
 * que el profesional acaba de comprobar con el paciente: si la cuenta ya tiene otro, 409 PORTAL_ACCOUNT_CHANGED,
 * sin código y sin anular el anterior. Es la única ruta que da un código a una cuenta ya creada: la anterior,
 * POST /patients/:patientId/portal-account/activation-link, se retira.
 * Los demás, 403 PORTAL_TREATING_ONLY, también con acceso excepcional o con el proceso en pausa o cerrado.
 * Avisa a los demás profesionales que tratan al paciente. Al usarse, cae cualquier sesión anterior.
 */
export interface PortalActivationCodeBody { email: string }
export interface PortalActivationCodeResult {
  portalAccountId: string;
  purpose: PortalCodePurpose;
  activation: PortalActivationCode;
}

/**
 * Respuesta de POST /portal-signup-requests/:id/link y /create-patient. Si quien acepta no trata al
 * paciente, `activation` es null: la cuenta queda PENDING y el código lo da su profesional.
 * Si el paciente ya tiene cuenta propia, también desactivada, /link → 409 PORTAL_ACCOUNT_ALREADY_EXISTS y la
 * solicitud sigue pendiente: se continúa por la cuenta que existe (dar código o cambiarle el correo).
 */
export interface PortalSignupDecisionContract {
  patientId: string;
  portalAccountId: string;
  activation: PortalActivationCode | null;
}

/**
 * POST /public/portal-signup/activation-info (público): qué cuenta abre el código. No lo gasta.
 *  - Mismas comprobaciones que /activate y, si algo no cumple, el mismo 400 PORTAL_ACTIVATION_INVALID.
 *  - Límite de intentos propio por IP, Cache-Control: no-store y Referrer-Policy: no-referrer.
 *  - No devuelve nombre del paciente ni de la consulta, y nunca se registra el cuerpo.
 */
export interface PortalActivationInfoBody { token: string }
export interface PortalActivationInfoContract {
  /** Correo con el que entrará. Si no es el suyo, la persona no sigue y avisa a la consulta. */
  email: string;
  accessorType: PortalAccessorType;
  /** Ya tenía contraseña: «elige una contraseña nueva». */
  isReset: boolean;
  /**
   * Textos que debe leer y aceptar antes de elegir contraseña (casillas desmarcadas). Solo es null si consta
   * aceptada la versión vigente por quien usa ahora la cuenta: se vuelven a pedir si aceptó una anterior o si
   * se cambió el correo. `privacyNoticeVersion` dice qué información mostrar: la del alta por QR
   * (portal-alta-qr-…) o la de la cuenta preparada en la consulta (portal-alta-consulta-…). Las versiones se
   * devuelven tal cual en PortalActivateAccountBody. En la cuenta de un tutor también es null: aún no tiene
   * texto propio, no se registra ninguna aceptación y solo se activa con pacientes de ejemplo.
   */
  notices: { privacyNoticeVersion: string; portalTermsVersion: string } | null;
}

/**
 * POST /public/portal-signup/activate (público) → { ok: true }. No inicia sesión ni deja cookies.
 * Los cuatro campos de los textos van juntos y son obligatorios solo si `notices` no era null; si faltan,
 * 400 PORTAL_NOTICES_REQUIRED y el código no se gasta.
 */
export interface PortalActivateAccountBody {
  token: string;
  /** De 12 a 128 caracteres, con mayúscula, minúscula y número. */
  password: string;
  privacyNoticeAcknowledged?: true;
  portalTermsAccepted?: true;
  privacyNoticeVersion?: string;
  portalTermsVersion?: string;
}

// DELETE /patients/:patientId/portal-account (OWNER, ADMIN, ASSISTANT, o quien trata) → { ok: true }:
// desactiva todas las cuentas del paciente y anula sus códigos.
//
// POST /patients/:patientId/portal-accounts/:accountId/release-email (OWNER, ADMIN) → { ok: true }: libera el
// correo sin verificar de una cuenta DISABLED. La cuenta sigue existiendo y contando como usada: no se puede
// preparar otra, y solo quien trata le pone un correo nuevo. Mientras tanto, `email` termina en `.invalid`:
// no se muestra como un correo.

/**
 * Aviso en la bandeja (StaffNotification) a los demás profesionales con proceso ACTIVO con el paciente. Lleva
 * type CLINICAL_ACCESS_NOTICE, este título y actionUrl /patients/<id>; el momento es `createdAt`.
 * body: «<Nombre y apellidos> (<rol>) <acción> de <iniciales del paciente>. Si no lo esperabas, coméntalo con
 * esa persona.» Acciones: «ha dado un código para activar | reactivar | poner una contraseña nueva en la
 * cuenta del portal» y «ha cambiado el correo de acceso al portal».
 */
export type PortalAccessNoticeTitle = 'Acceso al portal de un paciente que tratas';

/** `code` del cuerpo del error. El texto de `message` se puede mostrar tal cual. */
export type PortalAccountErrorCode =
  /** 403: solo quien trata al paciente. También al cambiar `portalAccessMode` en PATCH /patients/:id. */
  | 'PORTAL_TREATING_ONLY'
  /** 409: el paciente ya tiene su cuenta. */
  | 'PORTAL_ACCOUNT_ALREADY_EXISTS'
  /** 400: ese correo no se puede usar (no se dice por qué ni de quién es). */
  | 'PORTAL_EMAIL_UNAVAILABLE'
  /** 400: el modo de acceso del paciente no admite ese tipo de cuenta. */
  | 'PORTAL_ACCESS_MODE_NOT_ALLOWED'
  /** 409: las cuentas de tutor todavía no se pueden activar. */
  | 'PORTAL_GUARDIAN_NOT_AVAILABLE'
  /** 400: paciente archivado o con los datos bloqueados. */
  | 'PORTAL_PATIENT_CLOSED'
  /** 409: algo cambió mientras se guardaba; recargar. */
  | 'PORTAL_ACCOUNT_CHANGED'
  /** 400: faltan los textos del portal; el código sigue valiendo. */
  | 'PORTAL_NOTICES_REQUIRED'
  /** 400: código usado, caducado, anulado o que ya no procede; siempre el mismo mensaje. */
  | 'PORTAL_ACTIVATION_INVALID';
