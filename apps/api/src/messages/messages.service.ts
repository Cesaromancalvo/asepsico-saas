import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { AuthUser } from '../common/decorators/current-user.decorator';
import { encryptField } from '../common/crypto/field-encryption';
import { decryptMessage } from '../common/crypto/clinical-crypto';
import { SendMessageDto, SendProfessionalMessageDto, UpdateConversationDto } from './dto/message.dto';
import { messageIdFor, messageKeyReused } from './message-key.util';
import { routeToActiveMembers } from '../workspace-members/notification-recipients.util';
import { ClinicalAccessService, ClinicalScope, messageWindowFilter } from '../clinical-access/clinical-access.service';
import { CLINICAL_PROCESS_ORDER } from '../clinical-processes/clinical-process-order.util';

/**
 * Los mensajes con el paciente son CONTENIDO CLÍNICO: solo los lee quien le trata, y solo los de
 * SU tratamiento (ventanas de sus procesos). OWNER/ADMIN que no tratan al paciente ven como mucho
 * metadatos: que existe la conversación, su estado y la fecha de su última actividad. Nunca
 * cuerpo, adjuntos, número de mensajes ni número de no leídos.
 */
const CONVERSATION_METADATA_SELECT = {
  id: true, status: true, patientCanReply: true, closedAt: true, archivedAt: true, createdAt: true, updatedAt: true,
  patient: { select: { id: true, firstName: true, lastName: true, status: true } },
} as const;

/**
 * Último mensaje en la bandeja y al abrir la conversación: quién lo escribió y cuándo, NUNCA su texto ni
 * su adjunto. No se piden a la base de datos, así que tampoco se descifran: solo se leen en el hilo.
 */
const LAST_MESSAGE_SELECT = { id: true, senderType: true, createdAt: true, readByProfessionalAt: true, readByPatientAt: true } as const;

/** Lo único que el portal devuelve de un mensaje, en el hilo y al enviar. */
const PORTAL_MESSAGE_SELECT = { id: true, senderType: true, body: true, attachmentName: true, mimeType: true, createdAt: true, readByPatientAt: true } as const;
const toPortalMessage = (message: any) => Object.fromEntries(Object.keys(PORTAL_MESSAGE_SELECT).map((field) => [field, message[field]]));

/** 409 al enviar: el hilo que se está viendo no es el de la conversación de destino. */
export const CONVERSATION_PATIENT_MISMATCH = 'CONVERSATION_PATIENT_MISMATCH';

@Injectable()
export class MessagesService {
  private readonly logger = new Logger(MessagesService.name);
  private readonly access: ClinicalAccessService;

  constructor(private readonly prisma: PrismaService, @Optional() access?: ClinicalAccessService) {
    this.access = access ?? new ClinicalAccessService(prisma);
  }
  private p() { return this.prisma as any; }

  private assertClinicalRole(workspaceId: string, actor: AuthUser, resource = 'patient-messages') {
    return this.access.assertRoleAllowed(workspaceId, actor, ['OWNER', 'ADMIN', 'THERAPIST'], resource, 'No tienes acceso a mensajería clínica');
  }

  /** Escribir o gestionar la conversación: solo quien trata al paciente (proceso ACTIVO). */
  private async assertTreating(workspaceId: string, actor: AuthUser, patientId: string, resource: string) {
    await this.assertClinicalRole(workspaceId, actor);
    const { patient, scope } = await this.access.assertTreating(workspaceId, actor, patientId, resource);
    if (patient.deletedAt) throw new NotFoundException('Paciente no encontrado');
    return { patient, scope };
  }

  /** Leer la conversación: quien trata (sus ventanas) o autor de un proceso cerrado (las suyas). */
  private async assertCanRead(workspaceId: string, actor: AuthUser, patientId: string) {
    await this.assertClinicalRole(workspaceId, actor);
    const { patient, scope } = await this.access.assertCanRead(workspaceId, actor, patientId, 'patient-messages');
    if (patient.deletedAt) throw new NotFoundException('Paciente no encontrado');
    return { patient, scope };
  }

  private validateAttachment(dto: SendMessageDto) {
    const values = [dto.attachmentName, dto.attachmentKey, dto.mimeType];
    const supplied = values.filter(Boolean).length;
    if (supplied > 0 && supplied < 3) throw new BadRequestException('El adjunto requiere nombre, referencia segura y tipo de archivo');
    if (!supplied) return;
    const allowed = new Set(['application/pdf', 'image/jpeg', 'image/png']);
    if (!allowed.has(dto.mimeType!)) throw new BadRequestException('Tipo de archivo no permitido');
  }

  /** Conversación con el último mensaje (sin texto) DENTRO de las ventanas del actor. */
  private conversationSelect(scope: ClinicalScope) {
    return {
      ...CONVERSATION_METADATA_SELECT,
      messages: { where: messageWindowFilter(scope), orderBy: { createdAt: 'desc' as const }, take: 1, select: LAST_MESSAGE_SELECT },
    };
  }

  // body y attachmentName se cifran en reposo (lista única en common/crypto/clinical-crypto.ts).
  // Solo descifran thread()/portalThread() y las respuestas de send(): list() y getOrCreate() no llevan texto.
  private decryptMessage<T extends Record<string, any>>(message: T): T {
    return decryptMessage(message);
  }

  async list(workspaceId: string, actor: AuthUser, q?: string) {
    await this.assertClinicalRole(workspaceId, actor);
    const where: any = { workspaceId, status: { not: 'ARCHIVED' } };
    if (q?.trim()) where.patient = { OR: [{ firstName: { contains: q.trim(), mode: 'insensitive' } }, { lastName: { contains: q.trim(), mode: 'insensitive' } }] };
    if (actor.role === 'THERAPIST') where.patient = { ...(where.patient || {}), clinicalProcesses: { some: { workspaceId, therapistId: actor.sub } } };
    const rows = await this.p().conversation.findMany({ where, orderBy: { updatedAt: 'desc' }, select: CONVERSATION_METADATA_SELECT });
    if (!rows.length) return [];

    // Último mensaje (sin texto) y no leídos solo en las conversaciones de pacientes que trata ahora mismo, y
    // solo con mensajes de sus ventanas. El resto: metadatos.
    const { treatingPatientIds } = await this.access.listingContext(workspaceId, actor);
    const therapists = await this.activeTherapists(workspaceId, actor, rows.map((row: any) => row.patient.id), treatingPatientIds);
    const result = [];
    for (const row of rows) {
      const metadata = { ...row, therapist: therapists.get(row.patient.id) ?? null, lastActivityAt: row.updatedAt, canReadMessages: false, messages: [] as any[], unreadCount: null as number | null };
      if (!treatingPatientIds.has(row.patient.id)) { result.push(metadata); continue; }
      const scope = await this.access.resolveScope(workspaceId, actor, row.patient.id);
      if (!scope || scope.level !== 'TREATING') { result.push(metadata); continue; }
      const windowFilter = messageWindowFilter(scope);
      const [last, unreadCount] = await Promise.all([
        this.p().message.findMany({ where: { conversationId: row.id, ...windowFilter }, orderBy: { createdAt: 'desc' }, take: 1, select: LAST_MESSAGE_SELECT }),
        this.p().message.count({ where: { conversationId: row.id, senderType: 'PATIENT', readByProfessionalAt: null, ...windowFilter } }),
      ]);
      result.push({ ...metadata, canReadMessages: true, messages: last, unreadCount });
    }
    return result;
  }

  /**
   * Profesional del proceso ACTIVO de cada paciente de la bandeja (solo id y nombre). Si hay
   * varios activos, se prefiere el del propio actor y, si no, el abierto más recientemente. OWNER/ADMIN lo ven
   * siempre (quién atiende a quién es dato administrativo); un THERAPIST solo en los pacientes que
   * trata ahora (un autor de un proceso cerrado no averigua quién le sustituye).
   */
  private async activeTherapists(workspaceId: string, actor: AuthUser, patientIds: string[], treatingPatientIds: Set<string>) {
    const visible = actor.role === 'THERAPIST' ? patientIds.filter((id) => treatingPatientIds.has(id)) : patientIds;
    const out = new Map<string, { id: string; firstName: string; lastName: string }>();
    if (!visible.length) return out;
    const processes = await this.prisma.clinicalProcess.findMany({
      where: { workspaceId, patientId: { in: visible }, status: 'ACTIVE' },
      orderBy: CLINICAL_PROCESS_ORDER,
      select: { patientId: true, therapistId: true, therapist: { select: { id: true, firstName: true, lastName: true } } },
    });
    for (const process of processes) {
      if (!process.therapist) continue;
      const therapist = { id: process.therapist.id, firstName: process.therapist.firstName, lastName: process.therapist.lastName };
      const current = out.get(process.patientId);
      if (!current || (process.therapistId === actor.sub && current.id !== actor.sub)) out.set(process.patientId, therapist);
    }
    return out;
  }

  /**
   * Conversación del paciente; si no existe, la crea abierta. Una existente se devuelve TAL CUAL:
   * abrirla no la reabre. Para eso está PATCH /messages/:id con `status: 'OPEN'`.
   */
  async getOrCreate(workspaceId: string, actor: AuthUser, patientId: string) {
    const { scope } = await this.assertTreating(workspaceId, actor, patientId, 'patient-messages-open');
    const find = () => this.p().conversation.findFirst({ where: { workspaceId, patientId }, select: this.conversationSelect(scope) });
    let conversation = await find();
    if (!conversation) {
      // skipDuplicates: dos aperturas a la vez acaban en la misma conversación. No es un upsert, que
      // tocaría updatedAt (la «última actividad» de la bandeja) en una existente.
      await this.p().conversation.createMany({ data: [{ workspaceId, patientId }], skipDuplicates: true });
      conversation = await find();
    }
    if (!conversation) throw new NotFoundException('Conversación no encontrada');
    return conversation;
  }

  async thread(workspaceId: string, actor: AuthUser, conversationId: string) {
    await this.assertClinicalRole(workspaceId, actor);
    // Primero solo metadatos (sin mensajes): el contenido se carga DESPUÉS de decidir el acceso.
    const conversation = await this.p().conversation.findFirst({
      where: { id: conversationId, workspaceId, status: { not: 'ARCHIVED' } },
      select: { id: true, workspaceId: true, patientId: true, status: true, patientCanReply: true, closedAt: true, archivedAt: true, createdAt: true, updatedAt: true, patient: { select: { id: true, firstName: true, lastName: true, status: true } } },
    });
    if (!conversation) throw new NotFoundException('Conversación no encontrada');
    const { scope } = await this.assertCanRead(workspaceId, actor, conversation.patientId);
    const windowFilter = messageWindowFilter(scope);
    const messages = await this.p().message.findMany({
      where: { conversationId, ...windowFilter },
      orderBy: { createdAt: 'asc' },
      select: { id: true, senderType: true, senderUserId: true, body: true, attachmentName: true, mimeType: true, createdAt: true, readByProfessionalAt: true, readByPatientAt: true },
    });
    // Solo quien trata marca como leídos, y solo los mensajes que se devuelven aquí.
    if (scope.level === 'TREATING') {
      await this.markReturnedAsRead({ id: conversationId, workspaceId, patientId: conversation.patientId }, 'PATIENT', 'readByProfessionalAt', messages);
    }
    return { ...conversation, readOnly: scope.level !== 'TREATING', messages: messages.map((message: any) => this.decryptMessage(message)) };
  }

  /**
   * Marca como leídos los mensajes sin leer de la otra parte que están en `returned`, por id: uno que
   * llegue después de la lectura sigue sin leer. No pisa la fecha de los ya leídos.
   */
  private async markReturnedAsRead(
    conversation: { id: string; workspaceId: string; patientId: string },
    senderType: 'PATIENT' | 'PROFESSIONAL',
    readField: 'readByProfessionalAt' | 'readByPatientAt',
    returned: any[],
  ) {
    const ids = returned.filter((message) => message.senderType === senderType && !message[readField]).map((message) => message.id);
    if (!ids.length) return;
    const { id: conversationId, workspaceId, patientId } = conversation;
    await this.p().message.updateMany({
      where: { id: { in: ids }, conversationId, conversation: { workspaceId, patientId }, senderType, [readField]: null },
      data: { [readField]: new Date() },
    });
  }

  /**
   * Guarda el mensaje con su aviso y su auditoría: todo o nada. Con `key`, repetir el envío devuelve el
   * mensaje ya guardado, sin otro aviso ni otra anotación, y si el contenido es otro se rechaza. Quien
   * llama comprueba ANTES los permisos y el estado de la conversación, también en una repetición.
   */
  private async save(
    conversation: { id: string; workspaceId: string },
    message: { senderType: 'PATIENT' | 'PROFESSIONAL'; senderUserId?: string; readByPatientAt?: Date; readByProfessionalAt?: Date },
    dto: SendMessageDto,
    author: string,
    key: string | undefined,
    record: (tx: any, messageId: string) => Promise<void>,
  ) {
    const body = dto.body.trim();
    if (!body) throw new BadRequestException('El mensaje no puede estar vacío');
    const { id: conversationId, workspaceId } = conversation;
    const id = key === undefined ? undefined : messageIdFor({ workspaceId, conversationId, author }, key);
    const repeated = async () => {
      if (!id) return null;
      const row = await this.p().message.findFirst({ where: { id, conversationId, conversation: { workspaceId } } });
      if (!row) return null;
      const saved = this.decryptMessage(row);
      const same = row.senderType === message.senderType && saved.body === body
        && (['attachmentName', 'attachmentKey', 'mimeType'] as const).every((field) => (saved[field] || null) === (dto[field] || null));
      if (!same) throw messageKeyReused();
      return saved;
    };
    const existing = await repeated();
    if (existing) return existing;
    try {
      const created = await this.prisma.$transaction(async (tx: any) => {
        const row = await tx.message.create({ data: { ...(id ? { id } : {}), ...message, conversationId, body: encryptField(body)!, attachmentName: encryptField(dto.attachmentName), attachmentKey: dto.attachmentKey, mimeType: dto.mimeType } });
        await tx.conversation.updateMany({ where: { id: conversationId, workspaceId }, data: { updatedAt: new Date() } });
        await record(tx, row.id);
        return row;
      });
      return this.decryptMessage(created);
    } catch (error) {
      // La misma clave a la vez: la segunda espera a la primera y choca con su id.
      if (id && error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        const winner = await repeated();
        if (winner) return winner;
      }
      throw error;
    }
  }

  async send(workspaceId: string, actor: AuthUser, conversationId: string, dto: SendProfessionalMessageDto, key?: string) {
    await this.assertClinicalRole(workspaceId, actor);
    this.validateAttachment(dto);
    const conversation = await this.p().conversation.findFirst({ where: { id: conversationId, workspaceId } });
    if (!conversation) throw new NotFoundException('Conversación no encontrada');
    await this.assertTreating(workspaceId, actor, conversation.patientId, 'patient-messages-send');
    if (dto.patientId !== undefined && dto.patientId !== conversation.patientId) {
      await this.auditPatientMismatch(workspaceId, actor, conversation, dto.patientId);
      throw new ConflictException({
        statusCode: 409, code: CONVERSATION_PATIENT_MISMATCH,
        message: 'El mensaje no se ha enviado: la conversación abierta ha cambiado. Vuelve a abrirla y revisa a quién escribes.',
      });
    }
    if (conversation.status !== 'OPEN') throw new BadRequestException('La conversación está cerrada');
    return this.save({ id: conversationId, workspaceId }, { senderType: 'PROFESSIONAL', senderUserId: actor.sub, readByProfessionalAt: new Date() }, dto, `user:${actor.sub}`, key, async (tx, messageId) => {
      await tx.notification.createMany({ data: [{ workspaceId, audience: 'PATIENT', patientId: conversation.patientId, type: 'SYSTEM', title: 'Nuevo mensaje', body: 'Tienes un nuevo mensaje de tu profesional.', actionUrl: '/portal', status: 'SENT', scheduledAt: new Date(), sentAt: new Date(), dedupeKey: `message:${messageId}:patient` }], skipDuplicates: true });
      await tx.auditLog.create({ data: { workspaceId, actorId: actor.sub, action: 'MESSAGE_SENT', entityType: 'Message', entityId: messageId, metadata: { conversationId, patientId: conversation.patientId, hasAttachment: Boolean(dto.attachmentKey) } } });
    });
  }

  /**
   * Envío rechazado por no coincidir el paciente. Fuera de cualquier transacción, para que quede
   * aunque el envío se rechace. Solo ids: nunca el texto del mensaje, y el paciente declarado solo
   * si es de este espacio. Si la auditoría falla, el envío se rechaza igual.
   */
  private async auditPatientMismatch(workspaceId: string, actor: AuthUser, conversation: { id: string; patientId: string }, declaredPatientId: string) {
    try {
      const declared = await this.prisma.patient.findFirst({ where: { id: declaredPatientId, workspaceId }, select: { id: true } }).catch(() => null);
      await this.prisma.auditLog.create({ data: {
        workspaceId, actorId: actor.sub, action: 'MESSAGE_PATIENT_MISMATCH', entityType: 'Conversation', entityId: conversation.id,
        metadata: { patientId: conversation.patientId, ...(declared ? { declaredPatientId: declared.id } : {}) },
      } });
    } catch {
      this.logger.warn(`No se pudo auditar un envío rechazado (${CONVERSATION_PATIENT_MISMATCH}, conversación ${conversation.id})`);
    }
  }

  async update(workspaceId: string, actor: AuthUser, conversationId: string, dto: UpdateConversationDto) {
    await this.assertClinicalRole(workspaceId, actor);
    const conversation = await this.p().conversation.findFirst({ where: { id: conversationId, workspaceId } });
    if (!conversation) throw new NotFoundException('Conversación no encontrada');
    await this.assertTreating(workspaceId, actor, conversation.patientId, 'patient-messages-manage');
    const data: any = {};
    if (dto.patientCanReply !== undefined) data.patientCanReply = dto.patientCanReply;
    if (dto.status) {
      data.status = dto.status;
      data.closedAt = dto.status === 'CLOSED' ? new Date() : null;
      data.archivedAt = dto.status === 'ARCHIVED' ? new Date() : null;
    }
    // El cambio y su auditoría van juntos: si no se puede anotar, no se cambia.
    return this.prisma.$transaction(async (tx) => {
      // Escritura acotada al workspace (nunca solo por id).
      const { count } = await tx.conversation.updateMany({ where: { id: conversationId, workspaceId }, data });
      if (count === 0) throw new NotFoundException('Conversación no encontrada');
      const updated = await tx.conversation.findFirstOrThrow({ where: { id: conversationId, workspaceId }, select: { id: true, status: true, patientCanReply: true, closedAt: true, archivedAt: true, createdAt: true, updatedAt: true } });
      await tx.auditLog.create({ data: { workspaceId, actorId: actor.sub, action: 'CONVERSATION_UPDATED', entityType: 'Conversation', entityId: conversationId, metadata: { status: updated.status, patientCanReply: updated.patientCanReply } } });
      return updated;
    });
  }

  async portalThread(portal: any) {
    const conversation = await this.p().conversation.findFirst({ where: { workspaceId: portal.workspaceId, patientId: portal.patientId, status: { not: 'ARCHIVED' } }, include: { messages: { orderBy: { createdAt: 'asc' }, select: PORTAL_MESSAGE_SELECT } } });
    if (!conversation) return null;
    await this.markReturnedAsRead({ id: conversation.id, workspaceId: portal.workspaceId, patientId: portal.patientId }, 'PROFESSIONAL', 'readByPatientAt', conversation.messages);
    return { ...conversation, messages: conversation.messages.map((message: any) => this.decryptMessage(message)) };
  }

  async portalSend(portal: any, dto: SendMessageDto, key?: string) {
    this.validateAttachment(dto);
    const conversation = await this.p().conversation.findFirst({ where: { workspaceId: portal.workspaceId, patientId: portal.patientId } });
    if (!conversation) throw new NotFoundException('Conversación no disponible');
    if (conversation.status !== 'OPEN' || !conversation.patientCanReply) throw new ForbiddenException('La mensajería está cerrada por tu profesional');
    // El autor es la cuenta del portal: el paciente y su tutor entran con cuentas distintas.
    const message = await this.save({ id: conversation.id, workspaceId: portal.workspaceId }, { senderType: 'PATIENT', readByPatientAt: new Date() }, dto, `portal:${portal.portalAccountId}`, key, async (tx, messageId) => {
      const processes = await tx.clinicalProcess.findMany({ where: { workspaceId: portal.workspaceId, patientId: portal.patientId, status: 'ACTIVE' }, select: { therapistId: true } });
      // Profesional dado de baja sin reasignar ("decidir después") → el aviso va a OWNER/ADMIN activos.
      const routes = await routeToActiveMembers(tx, portal.workspaceId, processes.map((process: any) => process.therapistId));
      const recipients: string[] = [...new Set([...routes.values()].flat())];
      if (recipients.length) await tx.notification.createMany({ data: recipients.map((userId: string) => ({ workspaceId: portal.workspaceId, audience: 'PROFESSIONAL', userId, type: 'SYSTEM', title: 'Nuevo mensaje de paciente', body: 'Un paciente ha enviado un mensaje.', actionUrl: `/messages?patientId=${portal.patientId}`, status: 'SENT', scheduledAt: new Date(), sentAt: new Date(), dedupeKey: `message:${messageId}:professional:${userId}` })), skipDuplicates: true });
      await tx.auditLog.create({ data: { workspaceId: portal.workspaceId, actorId: null, action: 'PATIENT_MESSAGE_SENT', entityType: 'Message', entityId: messageId, metadata: { conversationId: conversation.id, patientId: portal.patientId, hasAttachment: Boolean(dto.attachmentKey) } } });
    });
    return toPortalMessage(message);
  }
}
