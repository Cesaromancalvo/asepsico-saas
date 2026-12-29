import { ValidationPipe } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { encryptField } from '../src/common/crypto/field-encryption';
import { DashboardService } from '../src/dashboard/dashboard.service';
import { SendMessageDto, SendProfessionalMessageDto } from '../src/messages/dto/message.dto';
import { MessagesService } from '../src/messages/messages.service';

/**
 * Mensajes contra PostgreSQL REAL: abrir la conversación marca como leídos solo los mensajes que
 * devuelve, la bandeja no lleva el texto de ninguno, y el envío comprueba el paciente del hilo que se está viendo. Como los demás *-db: solo con RACE_DATABASE_URL (BD DESECHABLE ya migrada); con
 * RACE_DATABASE_REQUIRED=1 su ausencia hace fallar la suite. Datos 100 % ficticios.
 */
const url = process.env.RACE_DATABASE_URL;
if (process.env.RACE_DATABASE_REQUIRED === '1' && !url) {
  throw new Error('RACE_DATABASE_REQUIRED=1 pero RACE_DATABASE_URL no está definida: este test no puede omitirse aquí.');
}
const describeDb = url ? describe : describe.skip;
jest.setTimeout(60_000);
const run = `messages-read-${Date.now()}`;
const HOUR = 3_600_000;

describeDb('Mensajes leídos (PostgreSQL real)', () => {
  let prisma: PrismaClient;
  let n = 0;
  beforeAll(() => { prisma = new PrismaClient({ datasourceUrl: url }); });
  afterAll(async () => { await prisma?.$disconnect(); });

  type Sender = 'PATIENT' | 'PROFESSIONAL';
  async function space() {
    const ws = (await prisma.workspace.create({ data: { name: `Consulta ficticia ${run}-${++n}` } })).id;
    const user = await prisma.user.create({ data: { email: `u${++n}-${run}@example.test`, passwordHash: 'hash-ficticio', firstName: 'Profesional', lastName: 'Ficticio' } });
    await prisma.workspaceMember.create({ data: { workspaceId: ws, userId: user.id, role: 'THERAPIST', isClinician: true } });
    const patient = await prisma.patient.create({ data: { workspaceId: ws, firstName: 'Paciente', lastName: 'Ficticio' } });
    const process = await prisma.clinicalProcess.create({ data: { workspaceId: ws, patientId: patient.id, therapistId: user.id, title: 'Proceso ficticio', createdAt: new Date(Date.now() - 48 * HOUR) } });
    const conversation = await prisma.conversation.create({ data: { workspaceId: ws, patientId: patient.id } });
    const message = (senderType: Sender, data: object = {}) => prisma.message.create({ data: { conversationId: conversation.id, senderType, body: encryptField('Mensaje ficticio')!, ...data } });
    return {
      ws, processId: process.id, conversationId: conversation.id, message,
      therapist: { sub: user.id, workspaceId: ws, role: 'THERAPIST', email: user.email } as any,
      portal: { workspaceId: ws, patientId: patient.id, portalAccountId: 'cuenta-ficticia', accessorType: 'PATIENT' } as any,
    };
  }
  /** Cliente que ejecuta `before` justo antes de la primera escritura de «leído»: el hueco entre leer y marcar. */
  const interleaved = (before: () => Promise<unknown>) => {
    let done = false;
    return prisma.$extends({ query: { message: { async updateMany({ args, query }) {
      if (!done) { done = true; await before(); }
      return query(args);
    } } } }) as any;
  };
  const find = (id: string) => prisma.message.findUniqueOrThrow({ where: { id } });

  it('profesional: el mensaje que llega entre la lectura y el marcado sigue sin leer, también en los contadores', async () => {
    const s = await space();
    const shown = await s.message('PATIENT', { createdAt: new Date(Date.now() - HOUR) });
    let late!: { id: string };
    const thread = await new MessagesService(interleaved(async () => { late = await s.message('PATIENT'); })).thread(s.ws, s.therapist, s.conversationId);
    expect(thread.messages.map((m: any) => m.id)).toEqual([shown.id]);
    expect((await find(shown.id)).readByProfessionalAt).not.toBeNull();
    expect((await find(late.id)).readByProfessionalAt).toBeNull();
    const service = new MessagesService(prisma as any);
    expect((await service.list(s.ws, s.therapist))[0].unreadCount).toBe(1);
    expect(JSON.stringify(await new DashboardService(prisma as any).get(s.therapist))).toContain(late.id);
    // Al volver a abrir ya se devuelve, y entonces sí queda leído.
    expect((await service.thread(s.ws, s.therapist, s.conversationId)).messages.map((m: any) => m.id)).toEqual([shown.id, late.id]);
    expect((await service.list(s.ws, s.therapist))[0].unreadCount).toBe(0);
  });

  describe('bandeja y apertura de la conversación: sin el texto de ningún mensaje', () => {
    const TEXTS = ['Texto ficticio del primero', 'Texto ficticio del segundo', 'Texto ficticio del último'];
    const FILE = 'adjunto-ficticio.pdf';
    /** Cliente que apunta los campos que se piden de los mensajes. */
    const watched = (selects: string[]) => prisma.$extends({ query: {
      message: { async findMany({ args, query }) { selects.push(JSON.stringify(args.select ?? 'todo')); return query(args); } },
      conversation: { async findFirst({ args, query }) { selects.push(JSON.stringify(args.select ?? 'todo')); return query(args); } },
    } }) as any;

    it('llevan quién escribió el último, cuándo y los no leídos; el texto solo sale al abrir el hilo', async () => {
      const s = await space();
      let last!: { id: string; createdAt: Date };
      for (const [i, text] of TEXTS.entries()) {
        last = await s.message(i === 1 ? 'PROFESSIONAL' : 'PATIENT', { body: encryptField(text)!, attachmentName: encryptField(FILE), createdAt: new Date(Date.now() - (3 - i) * HOUR) });
      }
      const stored = await prisma.message.findMany({ where: { conversationId: s.conversationId } });
      const secrets = [...TEXTS, FILE, ...stored.flatMap((m) => [m.body, m.attachmentName!])];
      const selects: string[] = [];
      const service = new MessagesService(watched(selects));
      const lastMessage = { id: last.id, senderType: 'PATIENT', createdAt: last.createdAt, readByProfessionalAt: null, readByPatientAt: null };

      const rows = await service.list(s.ws, s.therapist);
      const found = await service.list(s.ws, s.therapist, 'Paciente');
      const opened = await service.getOrCreate(s.ws, s.therapist, s.portal.patientId);
      expect(rows).toEqual(found);
      expect(rows).toEqual([expect.objectContaining({ canReadMessages: true, unreadCount: 2, messages: [lastMessage] })]);
      expect(opened.messages).toEqual([lastMessage]);
      for (const response of [rows, found, opened]) for (const secret of secrets) expect(JSON.stringify(response)).not.toContain(secret);
      expect(selects).toHaveLength(3);
      for (const select of selects) expect(select).not.toMatch(/todo|body|attachment/);

      const thread = await service.thread(s.ws, s.therapist, s.conversationId);
      expect(thread.messages.map((m: any) => m.body)).toEqual(TEXTS);
    });

    it('sin mensajes: lista vacía y cero sin leer, distinto de no poder leerlos', async () => {
      const s = await space();
      const service = new MessagesService(prisma as any);
      expect(await service.list(s.ws, s.therapist)).toEqual([expect.objectContaining({ canReadMessages: true, unreadCount: 0, messages: [] })]);
      expect((await service.getOrCreate(s.ws, s.therapist, s.portal.patientId)).messages).toEqual([]);

      await s.message('PATIENT', { body: encryptField(TEXTS[0])! });
      const owner = await prisma.user.create({ data: { email: `u${++n}-${run}@example.test`, passwordHash: 'hash-ficticio', firstName: 'Titular', lastName: 'Ficticia' } });
      await prisma.workspaceMember.create({ data: { workspaceId: s.ws, userId: owner.id, role: 'OWNER' } });
      const seen = await service.list(s.ws, { sub: owner.id, workspaceId: s.ws, role: 'OWNER', email: owner.email } as any);
      expect(seen).toEqual([expect.objectContaining({ canReadMessages: false, unreadCount: null, messages: [] })]);
    });
  });

  it('paciente: el mensaje que llega entre la lectura y el marcado sigue sin leer', async () => {
    const s = await space();
    const shown = await s.message('PROFESSIONAL');
    let late!: { id: string };
    const thread = await new MessagesService(interleaved(async () => { late = await s.message('PROFESSIONAL'); })).portalThread(s.portal);
    expect(thread!.messages.map((m: any) => m.id)).toEqual([shown.id]);
    expect((await find(shown.id)).readByPatientAt).not.toBeNull();
    expect((await find(late.id)).readByPatientAt).toBeNull();
    await new MessagesService(prisma as any).portalThread(s.portal);
    expect((await find(late.id)).readByPatientAt).not.toBeNull();
  });

  it('no toca los mensajes propios, los ya leídos, los de fuera de su tratamiento ni los de otro espacio', async () => {
    const [s, other] = [await space(), await space()];
    const readAt = new Date(Date.now() - HOUR);
    const untouched = [
      await s.message('PATIENT', { readByProfessionalAt: readAt }), await s.message('PROFESSIONAL', { readByPatientAt: readAt }),
      await s.message('PATIENT', { createdAt: new Date(Date.now() - 72 * HOUR) }),
      await other.message('PATIENT'), await other.message('PROFESSIONAL'),
    ];
    const [fromPatient, fromProfessional] = [await s.message('PATIENT'), await s.message('PROFESSIONAL')];
    const service = new MessagesService(prisma as any);
    await service.thread(s.ws, s.therapist, s.conversationId);
    expect(await find(fromProfessional.id)).toEqual(fromProfessional);
    await service.portalThread(s.portal);
    for (const row of untouched) expect(await find(row.id)).toEqual(row);
    expect(await find(fromPatient.id)).toMatchObject({ readByProfessionalAt: expect.any(Date), readByPatientAt: null });
    expect(await find(fromProfessional.id)).toMatchObject({ readByProfessionalAt: null, readByPatientAt: expect.any(Date) });
  });

  it('si la conversación no es del espacio al escribir, no se marca nada', async () => {
    const [s, other] = [await space(), await space()];
    const row = await s.message('PATIENT');
    await new MessagesService(interleaved(() => prisma.conversation.update({ where: { id: s.conversationId }, data: { workspaceId: other.ws } }))).thread(s.ws, s.therapist, s.conversationId);
    expect((await find(row.id)).readByProfessionalAt).toBeNull();
  });

  it('con el proceso cerrado, su autor lee sin marcar', async () => {
    const s = await space();
    // Anterior al cierre con margen: así no depende del milisegundo en que se guarde cada cosa.
    const row = await s.message('PATIENT', { createdAt: new Date(Date.now() - HOUR) });
    await prisma.clinicalProcess.update({ where: { id: s.processId }, data: { status: 'CLOSED', endedAt: new Date() } });
    const thread = await new MessagesService(prisma as any).thread(s.ws, s.therapist, s.conversationId);
    expect(thread).toMatchObject({ readOnly: true, messages: [{ id: row.id }] });
    expect((await find(row.id)).readByProfessionalAt).toBeNull();
  });

  describe('envío con el paciente del hilo visible', () => {
    const TEXT = 'Texto ficticio que no debe quedar en ningún sitio';
    const service = () => new MessagesService(prisma as any);
    const attempt = (s: any, patientId?: string, conversationId = s.conversationId) =>
      service().send(s.ws, s.therapist, conversationId, { body: TEXT, ...(patientId === undefined ? {} : { patientId }) } as any).then(() => null, (e) => e);
    /** Otro paciente del mismo espacio, que el profesional también trata. */
    const secondPatient = async (s: any) => {
      const patient = await prisma.patient.create({ data: { workspaceId: s.ws, firstName: 'Segundo', lastName: 'Ficticio' } });
      await prisma.clinicalProcess.create({ data: { workspaceId: s.ws, patientId: patient.id, therapistId: s.therapist.sub, title: 'Proceso ficticio' } });
      return patient.id;
    };
    const state = async (s: any) => ({
      conversation: await prisma.conversation.findUnique({ where: { id: s.conversationId } }),
      messages: await prisma.message.count({ where: { conversation: { workspaceId: s.ws } } }),
      notifications: await prisma.notification.count({ where: { workspaceId: s.ws } }),
    });

    it('si no coincide: 409, nada escrito y el rechazo queda auditado solo con ids', async () => {
      const [s, other] = [await space(), await space()];
      const second = await secondPatient(s);
      const before = await state(s);
      const cases: [string, object][] = [
        [second, { patientId: s.portal.patientId, declaredPatientId: second }],
        // De otro espacio, inexistente o no representable en la BD: no se guarda lo declarado.
        [other.portal.patientId, { patientId: s.portal.patientId }],
        ['paciente-inexistente', { patientId: s.portal.patientId }],
        ['x\u0000', { patientId: s.portal.patientId }],
      ];
      const seen: string[] = [];
      for (const [declared, metadata] of cases) {
        const error = await attempt(s, declared);
        expect(error.getStatus()).toBe(409);
        expect(Object.keys(error.getResponse()).sort()).toEqual(['code', 'message', 'statusCode']);
        expect(error.getResponse().code).toBe('CONVERSATION_PATIENT_MISMATCH');
        expect(JSON.stringify(error.getResponse())).not.toMatch(new RegExp(`${s.portal.patientId}|Paciente Ficticio`));
        // La anotación nueva, por id y no por fecha: dos pueden caer en el mismo milisegundo.
        const [audit, ...rest] = await prisma.auditLog.findMany({ where: { workspaceId: s.ws, id: { notIn: seen } } });
        expect(rest).toEqual([]);
        seen.push(audit.id);
        expect(audit).toMatchObject({ actorId: s.therapist.sub, action: 'MESSAGE_PATIENT_MISMATCH', entityType: 'Conversation', entityId: s.conversationId });
        expect(audit.metadata).toEqual(metadata);
      }
      expect(await state(s)).toEqual(before);
      const audits = await prisma.auditLog.findMany({ where: { workspaceId: s.ws } });
      expect(audits).toHaveLength(cases.length);
      expect(JSON.stringify(audits)).not.toContain(TEXT);
      expect(await prisma.auditLog.count({ where: { workspaceId: other.ws } })).toBe(0);
    });

    it('si coincide o no se envía, el mensaje sale como siempre', async () => {
      const s = await space();
      expect(await attempt(s, s.portal.patientId)).toBeNull();
      expect(await attempt(s)).toBeNull();
      expect(await state(s)).toMatchObject({ messages: 2, notifications: 2 });
      expect(await prisma.auditLog.count({ where: { workspaceId: s.ws, action: 'MESSAGE_PATIENT_MISMATCH' } })).toBe(0);
    });

    it('sin acceso al paciente manda el 403, y con una conversación de otro espacio el 404', async () => {
      const [s, other] = [await space(), await space()];
      await prisma.clinicalProcess.update({ where: { id: s.processId }, data: { status: 'CLOSED', endedAt: new Date() } });
      expect((await attempt(s, 'otro')).getStatus()).toBe(403);
      expect((await attempt(s, s.portal.patientId, other.conversationId)).getStatus()).toBe(404);
      expect(await prisma.auditLog.count({ where: { action: 'MESSAGE_PATIENT_MISMATCH', workspaceId: { in: [s.ws, other.ws] } } })).toBe(0);
    });

    it('si la auditoría falla, el envío se rechaza igual y el aviso del log no lleva el texto', async () => {
      const s = await space();
      const failing = new MessagesService(prisma.$extends({ query: { auditLog: { async create() { throw new Error('fallo ficticio'); } } } }) as any);
      const warn = jest.spyOn((failing as any).logger, 'warn').mockImplementation(() => undefined);
      const error = await failing.send(s.ws, s.therapist, s.conversationId, { body: TEXT, patientId: 'otro' } as any).catch((e) => e);
      expect(error.getStatus()).toBe(409);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(warn.mock.calls)).not.toContain(TEXT);
      expect(await state(s)).toMatchObject({ messages: 0, notifications: 0 });
    });

    it('validación: patientId opcional, nunca null ni vacío, y el portal no lo admite', async () => {
      const pipe = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true });
      const parse = (metatype: any, body: object) => pipe.transform(body, { type: 'body', metatype }).then(() => 200, (e) => e.getStatus());
      expect(await parse(SendProfessionalMessageDto, { body: 'x' })).toBe(200);
      expect(await parse(SendProfessionalMessageDto, { body: 'x', patientId: 'p' })).toBe(200);
      for (const patientId of [null, '', 5, 'x'.repeat(65)]) expect(await parse(SendProfessionalMessageDto, { body: 'x', patientId })).toBe(400);
      expect(await parse(SendMessageDto, { body: 'x', patientId: 'p' })).toBe(400);
    });
  });

  describe('abrir la conversación desde el paciente', () => {
    const service = () => new MessagesService(prisma as any);
    const open = (s: any) => service().getOrCreate(s.ws, s.therapist, s.portal.patientId);

    it.each(['OPEN', 'CLOSED', 'ARCHIVED'] as const)('%s: se devuelve sin cambiar nada', async (status) => {
      const s = await space();
      await s.message('PATIENT');
      const at = new Date(Date.now() - HOUR);
      const before = await prisma.conversation.update({ where: { id: s.conversationId }, data: { status, closedAt: status === 'CLOSED' ? at : null, archivedAt: status === 'ARCHIVED' ? at : null } });
      expect(await open(s)).toMatchObject({ id: s.conversationId, status, messages: [{ senderType: 'PATIENT' }] });
      expect(await prisma.conversation.findUnique({ where: { id: s.conversationId } })).toEqual(before);
    });

    it('cerrada o archivada solo se reabre con la acción expresa', async () => {
      const s = await space();
      for (const status of ['CLOSED', 'ARCHIVED'] as const) {
        await service().update(s.ws, s.therapist, s.conversationId, { status });
        await open(s);
        await expect(service().send(s.ws, s.therapist, s.conversationId, { body: 'Mensaje ficticio' })).rejects.toMatchObject({ status: 400 });
        await service().update(s.ws, s.therapist, s.conversationId, { status: 'OPEN' });
        expect(await open(s)).toMatchObject({ status: 'OPEN', closedAt: null, archivedAt: null });
      }
    });

    it('si no existe se crea abierta, una sola aunque se pida varias veces a la vez', async () => {
      const s = await space();
      await prisma.conversation.delete({ where: { id: s.conversationId } });
      const opened = await Promise.all([1, 2, 3, 4].map(() => open(s)));
      expect(new Set(opened.map((c) => c.id)).size).toBe(1);
      expect(opened[0]).toMatchObject({ status: 'OPEN', messages: [] });
      expect(await prisma.conversation.count({ where: { workspaceId: s.ws } })).toBe(1);
    });
  });

  describe('cambiar el estado de la conversación', () => {
    const at = () => new Date(Date.now() - HOUR);
    const archived = async () => {
      const s = await space();
      const row = await prisma.conversation.update({ where: { id: s.conversationId }, data: { status: 'ARCHIVED', archivedAt: at() } });
      return { ...s, row };
    };
    const current = (s: any) => prisma.conversation.findUnique({ where: { id: s.conversationId } });
    const updates = (s: any) => prisma.auditLog.findMany({ where: { workspaceId: s.ws, action: 'CONVERSATION_UPDATED' } });
    const reopen = (s: any, actor: any, client: any = prisma) => new MessagesService(client).update(s.ws, actor, s.conversationId, { status: 'OPEN' });

    it('reabrir deja su anotación, con quién y el estado', async () => {
      const s = await archived();
      expect(await reopen(s, s.therapist)).toMatchObject({ id: s.conversationId, status: 'OPEN', archivedAt: null });
      const audits = await updates(s);
      expect(audits).toHaveLength(1);
      expect(audits[0]).toMatchObject({ actorId: s.therapist.sub, entityType: 'Conversation', entityId: s.conversationId, metadata: { status: 'OPEN', patientCanReply: true } });
    });

    it('si la anotación falla, el estado no cambia', async () => {
      const s = await archived();
      const failing = prisma.$extends({ query: { auditLog: { async create() { throw new Error('fallo ficticio'); } } } });
      await expect(reopen(s, s.therapist, failing)).rejects.toThrow('fallo ficticio');
      expect(await current(s)).toEqual(s.row);
      expect(await updates(s)).toEqual([]);
    });

    it.each([['THERAPIST', true], ['OWNER', true], ['OWNER', false], ['ASSISTANT', false]] as const)('%s (clínico: %s) que no trata al paciente: 403 y el estado no cambia', async (role, isClinician) => {
      const s = await archived();
      const user = await prisma.user.create({ data: { email: `u${++n}-${run}@example.test`, passwordHash: 'hash-ficticio', firstName: 'Otra persona', lastName: 'Ficticia' } });
      await prisma.workspaceMember.create({ data: { workspaceId: s.ws, userId: user.id, role, isClinician } });
      await expect(reopen(s, { sub: user.id, workspaceId: s.ws, role, email: user.email })).rejects.toMatchObject({ status: 403 });
      expect(await current(s)).toEqual(s.row);
      expect(await updates(s)).toEqual([]);
    });
  });
});
