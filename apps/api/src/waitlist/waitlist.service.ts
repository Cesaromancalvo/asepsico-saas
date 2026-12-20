import { BadRequestException, Injectable, InternalServerErrorException, Logger, Optional } from '@nestjs/common';
import { Prisma, WaitlistContactPreference } from '@prisma/client';
import { encryptModelData } from '../common/crypto/clinical-crypto';
import { PrismaService } from '../database/prisma.service';
import { CreateWaitlistEntryDto } from './dto/create-waitlist-entry.dto';
import { WaitlistNotifier } from './waitlist-notifier';
import { checkFormToken, hashWaitlistEmail, issueFormToken } from './waitlist-crypto';
import { normalizeWaitlistPhone } from './waitlist-phone';
import { waitlistRoute } from './waitlist-route';
import { CURRENT_WAITLIST_PRIVACY_POLICY_VERSION, WAITLIST_FORM_MIN_SECONDS, isWaitlistPolicyVersionAccepted } from './waitlist.config';

/** Respuesta única para alta nueva, alta repetida y honeypot: no revela si el email ya estaba. */
export const WAITLIST_ACCEPTED = { status: 'accepted' } as const;

/**
 * Lista de espera pública. Fuera de cualquier workspace (no hay workspaceId: es anterior a tener
 * cuenta). Reglas:
 *  - name, email, tools y phone se guardan cifrados (registro waitlistEntry en clinical-crypto.ts).
 *  - Se acepta la política vigente (v8, waitlist.config.ts) y la v7 solo durante su transición; el
 *    resto → 400 WAITLIST_POLICY_VERSION_RETIRED.
 *  - contactPreference y phone (contactFor): sin preferencia; teléfono opcional en la v8 y obligatorio
 *    en la v7, siempre en E.164.
 *  - Ruta (waitlist-route.ts): solicitud de espacio o lista de espera, derivada de la versión y de
 *    `situation`. No se guarda aparte; solo se usa para el aviso interno (recuento por ruta).
 *  - La preferencia, como el resto de datos, no sale en logs ni en el aviso interno.
 *  - Deduplicación por emailHash (HMAC); una segunda alta no toca la fila y no lo revela.
 *  - Los logs no llevan nunca nombre, email, teléfono, herramientas, hash ni IP: solo el tipo de evento.
 *  - No se guarda IP ni user-agent: el rate limit por IP vive solo en la memoria del throttler.
 */
@Injectable()
export class WaitlistService {
  private readonly logger = new Logger('Waitlist');

  constructor(private readonly prisma: PrismaService, @Optional() private readonly notifier?: WaitlistNotifier) {}

  formToken() {
    return { formToken: issueFormToken(), minSeconds: WAITLIST_FORM_MIN_SECONDS };
  }

  async submit(dto: CreateWaitlistEntryDto): Promise<typeof WAITLIST_ACCEPTED> {
    if (dto.website && dto.website.trim() !== '') {
      this.logger.warn('Alta descartada: honeypot relleno');
      return WAITLIST_ACCEPTED;
    }

    // La vigente (v8) y la v7 durante su transición. El DTO deja pasar las retiradas para darles este code
    // propio; se comprueba aquí también por defensa en profundidad (no depende del ValidationPipe).
    if (!isWaitlistPolicyVersionAccepted(dto.privacyPolicyVersion)) {
      this.logger.warn('Alta rechazada: versión de la política retirada o no vigente');
      throw new BadRequestException({ statusCode: 400, code: 'WAITLIST_POLICY_VERSION_RETIRED', message: 'Esta versión de la política ya no está vigente. Recarga la página y vuelve a enviar el formulario.' });
    }

    // Ninguna política vigente ofrece comunicaciones comerciales: no se registra una solicitud que no recoge.
    if (dto.commercialConsentRequested === true) {
      this.logger.warn('Alta rechazada: casilla comercial con una versión de la política que no la ofrece');
      throw new BadRequestException({ statusCode: 400, code: 'WAITLIST_COMMERCIAL_NOT_OFFERED', message: 'Esta versión de la política no incluye comunicaciones comerciales.' });
    }

    const { contactPreference, phone } = this.contactFor(dto);

    const token = checkFormToken(dto.formToken);
    if (token === 'too-fast') {
      this.logger.warn('Alta rechazada: formulario enviado demasiado rápido');
      throw new BadRequestException({ statusCode: 400, code: 'WAITLIST_FORM_TOO_FAST', message: 'Espera unos segundos y vuelve a enviar el formulario.' });
    }
    if (token !== 'ok') {
      this.logger.warn('Alta rechazada: token de formulario inválido o caducado');
      throw new BadRequestException({ statusCode: 400, code: 'WAITLIST_FORM_TOKEN_INVALID', message: 'El formulario ha caducado. Vuelve a enviarlo.' });
    }

    const now = new Date();
    const data = encryptModelData('waitlistEntry', {
      name: dto.name,
      email: dto.email.trim(),
      situation: dto.situation,
      tools: dto.tools ? dto.tools : null,
      phone,
      contactPreference,
      professionalsCount: dto.professionalsCount ?? null,
      source: dto.source ?? null,
      privacyPolicyVersion: dto.privacyPolicyVersion,
      privacyAcceptedAt: now,
      // La política vigente no ofrece comunicaciones comerciales (true ya se ha rechazado arriba). Las
      // columnas siguen por las altas v2 y el consentimiento válido solo lo fija waitlist:confirm-commercial.
      commercialConsentRequested: false,
      commercialConsentRequestedAt: null,
    });

    // Solo CREATE (nunca upsert): una segunda alta con el mismo email no cambia nada de la fila
    // existente (ni nombre, ni herramientas, ni situación, ni consentimientos) y recibe el mismo
    // 202. El índice único de emailHash lo garantiza también con altas simultáneas (P2002).
    // Una fila suprimida tiene emailHash null, así que volver a apuntarse crea un alta nueva.
    try {
      await this.prisma.waitlistEntry.create({ data: { ...data, emailHash: hashWaitlistEmail(dto.email) } });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        this.logger.log('Alta repetida: sin cambios');
        return WAITLIST_ACCEPTED;
      }
      // Nunca se registra el error de Prisma tal cual: podría incluir valores de la consulta.
      this.logger.error(`Alta no guardada: error de base de datos (${(error as { code?: string })?.code ?? 'desconocido'})`);
      throw new InternalServerErrorException();
    }

    this.logger.log('Alta en la lista de espera registrada');
    // Aviso interno al Jefe (sin datos del apuntado), ya guardada el alta. Solo programa el envío:
    // nunca bloquea ni hace fallar la respuesta pública. Las altas repetidas no avisan.
    try {
      this.notifier?.notifyNewEntry(waitlistRoute(dto.privacyPolicyVersion, dto.situation));
    } catch {
      this.logger.warn('Aviso de lista de espera no programado');
    }
    return WAITLIST_ACCEPTED;
  }

  /**
   * Preferencia de contacto y teléfono. Ninguna versión aceptada ofrece el campo de preferencia (si
   * llega → 400 WAITLIST_CONTACT_PREFERENCE_NOT_OFFERED):
   *  - v8 (vigente): teléfono OPCIONAL. Con teléfono válido → PHONE_AND_EMAIL; sin él (o vacío) →
   *    EMAIL_ONLY y phone null (invariante «PHONE_AND_EMAIL ⇔ teléfono» de las filas activas).
   *  - v7 (transición): teléfono obligatorio y PHONE_AND_EMAIL, como cuando era la vigente.
   * Los errores y los logs nombran el campo, nunca el valor.
   */
  private contactFor(dto: CreateWaitlistEntryDto): { contactPreference: WaitlistContactPreference; phone: string | null } {
    // La preferencia se comprueba antes que el teléfono: un formulario v6 enviado con otra versión
    // (landing mal desplegada) recibe un code que señala el fallo de la landing, no el de la persona.
    if (dto.contactPreference !== undefined) {
      this.logger.warn('Alta rechazada: preferencia de contacto con una versión de la política que no la ofrece');
      throw new BadRequestException({ statusCode: 400, code: 'WAITLIST_CONTACT_PREFERENCE_NOT_OFFERED', message: 'Esta versión de la política no incluye la preferencia de contacto. Recarga la página y vuelve a enviar el formulario.' });
    }
    if (dto.privacyPolicyVersion === CURRENT_WAITLIST_PRIVACY_POLICY_VERSION) {
      const phone = this.optionalPhone(dto);
      return { contactPreference: phone ? WaitlistContactPreference.PHONE_AND_EMAIL : WaitlistContactPreference.EMAIL_ONLY, phone };
    }
    return { contactPreference: WaitlistContactPreference.PHONE_AND_EMAIL, phone: this.requiredPhone(dto) };
  }

  /** v8: teléfono opcional. Vacío o ausente → null; si llega, tiene que ser válido. */
  private optionalPhone(dto: CreateWaitlistEntryDto): string | null {
    if (typeof dto.phone !== 'string' || dto.phone === '') return null;
    return this.validPhone(dto.phone);
  }

  /** Teléfono obligatorio, en E.164. Una cadena vacía cuenta como «no enviado». */
  private requiredPhone(dto: CreateWaitlistEntryDto): string {
    const sent = typeof dto.phone === 'string' && dto.phone !== '';
    if (!sent) {
      this.logger.warn('Alta rechazada: falta el teléfono');
      throw new BadRequestException({ statusCode: 400, code: 'WAITLIST_PHONE_REQUIRED', message: 'El teléfono es obligatorio.' });
    }
    return this.validPhone(dto.phone as string);
  }

  private validPhone(raw: string): string {
    const phone = normalizeWaitlistPhone(raw);
    if (!phone) {
      this.logger.warn('Alta rechazada: teléfono con formato no válido');
      throw new BadRequestException({ statusCode: 400, code: 'WAITLIST_PHONE_INVALID', message: 'El teléfono no tiene un formato válido.' });
    }
    return phone;
  }
}
