import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import request = require('supertest');
import { CsrfGuard, PortalCsrfGuard } from '../src/common/guards/csrf.guard';
import { JwtAuthGuard } from '../src/common/guards/jwt-auth.guard';
import { buildCorsDelegate } from '../src/config/cors';
import { messageIdFor, parseMessageKey } from '../src/messages/message-key.util';
import { MessagesController } from '../src/messages/messages.controller';
import { MessagesService } from '../src/messages/messages.service';
import { PortalGuard } from '../src/portal/portal.guard';

/**
 * Envío repetido de un mensaje contra PostgreSQL REAL: con la misma clave se guarda una sola vez, con un
 * aviso y una anotación, del equipo y del portal. Solo con RACE_DATABASE_URL (BD DESECHABLE ya migrada);
 * con RACE_DATABASE_REQUIRED=1 su ausencia hace fallar la suite. Datos 100 % ficticios.
 */
const url = process.env.RACE_DATABASE_URL;
if (process.env.RACE_DATABASE_REQUIRED === '1' && !url) {
  throw new Error('RACE_DATABASE_REQUIRED=1 pero RACE_DATABASE_URL no está definida: este test no puede omitirse aquí.');
}
const describeDb = url ? describe : describe.skip;
jest.setTimeout(60_000);
const run = `messages-key-${Date.now()}`;
const KEY = 'clave-ficticia-0001';
const OTHER_KEY = 'clave-ficticia-0002';
const TEXT = 'Texto ficticio del mensaje';

describe('Clave de envío', () => {
  it('formato: opcional; vacía, corta, larga, repetida o con otros caracteres se rechaza', () => {
    expect(parseMessageKey(undefined)).toBeUndefined();
    expect(parseMessageKey(KEY)).toBe(KEY);
    for (const bad of ['', 'corta', 'x'.repeat(121), `${KEY}, ${KEY}`, 'clave ficticia 0001', `${KEY}\u0000`, `${KEY}\n`, [KEY, KEY], null]) {
      expect(() => parseMessageKey(bad)).toThrow('La clave de envío no es válida');
    }
  });

  it('el id tiene forma de cuid y cambia con cada parte, sin confundir dónde acaba una y empieza otra', () => {
    const scope = { workspaceId: 'w', conversationId: 'c', author: 'user:a' };
    const id = messageIdFor(scope, KEY);
    expect(id).toMatch(/^c[a-z0-9]{24}$/);
    expect(messageIdFor(scope, KEY)).toBe(id);
    const others = [messageIdFor({ ...scope, workspaceId: 'w2' }, KEY), messageIdFor({ ...scope, conversationId: 'c2' }, KEY), messageIdFor({ ...scope, author: 'portal:a' }, KEY), messageIdFor(scope, OTHER_KEY), messageIdFor({ ...scope, workspaceId: 'wc', conversationId: '' }, KEY)];
    expect(new Set([id, ...others]).size).toBe(6);
  });
});

describeDb('Envío repetido de un mensaje (PostgreSQL real)', () => {
  let prisma: PrismaClient;
  let n = 0;
  beforeAll(() => { prisma = new PrismaClient({ datasourceUrl: url }); });
  afterAll(async () => { await prisma?.$disconnect(); });

  async function member(ws: string, role = 'THERAPIST') {
    const user = await prisma.user.create({ data: { email: `u${++n}-${run}@example.test`, passwordHash: 'hash-ficticio', firstName: 'Profesional', lastName: 'Ficticio' } });
    await prisma.workspaceMember.create({ data: { workspaceId: ws, userId: user.id, role: role as any, isClinician: role !== 'ASSISTANT' } });
    return { sub: user.id, workspaceId: ws, role, email: user.email } as any;
  }
  async function patientOf(ws: string, therapist: any) {
    const patient = await prisma.patient.create({ data: { workspaceId: ws, firstName: 'Paciente', lastName: 'Ficticio' } });
    const process = await prisma.clinicalProcess.create({ data: { workspaceId: ws, patientId: patient.id, therapistId: therapist.sub, title: 'Proceso ficticio' } });
    const conversation = await prisma.conversation.create({ data: { workspaceId: ws, patientId: patient.id } });
    return { ws, patientId: patient.id, processId: process.id, conversationId: conversation.id };
  }
  async function space() {
    const ws = (await prisma.workspace.create({ data: { name: `Consulta ficticia ${run}-${++n}` } })).id;
    const therapist = await member(ws);
    const p = await patientOf(ws, therapist);
    return { ...p, therapist, portal: { workspaceId: ws, patientId: p.patientId, portalAccountId: 'cuenta-ficticia-1', accessorType: 'PATIENT' } as any };
  }
  type Space = Awaited<ReturnType<typeof space>>;
  type Sender = (s: Space, dto: any, key?: string, client?: any) => Promise<any>;
  const staff: Sender = (s, dto, key, client = prisma) => new MessagesService(client).send(s.ws, s.therapist, s.conversationId, dto, key);
  const portal: Sender = (s, dto, key, client = prisma) => new MessagesService(client).portalSend(s.portal, dto, key);
  const totals = async (s: Space) => ({
    messages: await prisma.message.count({ where: { conversation: { workspaceId: s.ws } } }),
    notifications: await prisma.notification.count({ where: { workspaceId: s.ws } }),
    audits: await prisma.auditLog.count({ where: { workspaceId: s.ws, action: { in: ['MESSAGE_SENT', 'PATIENT_MESSAGE_SENT'] } } }),
  });
  const times = (count: number) => ({ messages: count, notifications: count, audits: count });
  const conversation = (s: Space) => prisma.conversation.findUnique({ where: { id: s.conversationId } });

  describe.each<[string, Sender]>([['equipo', staff], ['portal', portal]])('%s', (_name, send) => {
    it('la misma clave y el mismo contenido: el mensaje ya guardado, sin otro aviso ni otra anotación', async () => {
      const s = await space();
      const attached = { body: TEXT, attachmentName: 'adjunto-ficticio.pdf', attachmentKey: 'ref-ficticia', mimeType: 'application/pdf' };
      const first = await send(s, attached, KEY);
      expect(first).toMatchObject({ body: TEXT, attachmentName: attached.attachmentName, mimeType: attached.mimeType });
      const before = await conversation(s);
      expect(await send(s, { ...attached, body: `  ${TEXT} ` }, KEY)).toEqual(first);
      expect(await totals(s)).toEqual(times(1));
      expect(await conversation(s)).toEqual(before);
    });

    it('la misma clave con otro contenido: 409, sin guardar nada ni enseñar el otro mensaje', async () => {
      const s = await space();
      await send(s, { body: TEXT }, KEY);
      for (const dto of [{ body: 'Otro texto' }, { body: TEXT, attachmentName: 'a.pdf', attachmentKey: 'ref', mimeType: 'application/pdf' }]) {
        const error = await send(s, dto, KEY).catch((e) => e);
        expect(error.getStatus()).toBe(409);
        expect(error.getResponse().code).toBe('MESSAGE_KEY_REUSED');
        expect(JSON.stringify(error.getResponse())).not.toContain(TEXT);
      }
      expect(await totals(s)).toEqual(times(1));
    });

    it('varias peticiones a la vez con la misma clave: un solo mensaje, y todas lo devuelven', async () => {
      for (let round = 0; round < 5; round += 1) {
        const s = await space();
        const sent = await Promise.all(Array.from({ length: 6 }, () => send(s, { body: TEXT }, KEY)));
        expect(new Set(sent.map((m) => m.id)).size).toBe(1);
        expect(sent.every((m) => m.body === TEXT)).toBe(true);
        expect(await totals(s)).toEqual(times(1));
      }
    });

    it('a la vez con la misma clave y distinto contenido: se guarda uno y el otro se rechaza', async () => {
      const s = await space();
      const results = await Promise.all(['Uno', 'Dos'].map((body) => send(s, { body }, KEY).then((m) => m.body, (e) => e.getStatus())));
      expect(results.filter((r) => r === 409)).toHaveLength(1);
      expect(await totals(s)).toEqual(times(1));
    });

    it('sin clave, o con otra, cada envío es un mensaje', async () => {
      const s = await space();
      for (const key of [undefined, undefined, KEY, OTHER_KEY]) await send(s, { body: TEXT }, key);
      expect(await totals(s)).toEqual(times(4));
    });

    it('si falla la anotación no queda ni el mensaje ni el aviso, y repetirlo lo guarda', async () => {
      const s = await space();
      const before = await conversation(s);
      const failing = prisma.$extends({ query: { auditLog: { async create() { throw new Error('fallo ficticio'); } } } });
      for (const key of [KEY, undefined]) await expect(send(s, { body: TEXT }, key, failing)).rejects.toThrow('fallo ficticio');
      expect(await totals(s)).toEqual(times(0));
      expect(await conversation(s)).toEqual(before);
      await send(s, { body: TEXT }, KEY);
      expect(await totals(s)).toEqual(times(1));
    });

    it('con la conversación cerrada, la repetición se rechaza igual que un envío nuevo', async () => {
      const s = await space();
      await send(s, { body: TEXT }, KEY);
      await prisma.conversation.update({ where: { id: s.conversationId }, data: { status: 'CLOSED' } });
      const status = (key: string) => send(s, { body: TEXT }, key).then(() => 200, (e) => e.getStatus());
      expect(await status(KEY)).toBe(await status(OTHER_KEY));
      expect(await status(KEY)).toBeGreaterThanOrEqual(400);
    });
  });

  it('la clave vale solo en su espacio, su conversación y su autor', async () => {
    const [s, other] = [await space(), await space()];
    const second = await patientOf(s.ws, s.therapist);
    const colleague = await member(s.ws);
    await prisma.clinicalProcess.create({ data: { workspaceId: s.ws, patientId: s.patientId, therapistId: colleague.sub, title: 'Proceso ficticio' } });
    const service = new MessagesService(prisma as any);
    const sent = [
      await staff(s, { body: TEXT }, KEY), await staff(other, { body: TEXT }, KEY),
      await service.send(s.ws, s.therapist, second.conversationId, { body: TEXT }, KEY),
      await service.send(s.ws, colleague, s.conversationId, { body: 'De otra persona del equipo' }, KEY),
      await portal(s, { body: 'Del paciente' }, KEY),
      await service.portalSend({ ...s.portal, portalAccountId: 'cuenta-ficticia-2', accessorType: 'GUARDIAN' }, { body: 'De su tutor' }, KEY),
    ];
    expect(new Set(sent.map((m) => m.id)).size).toBe(6);
  });

  it('la repetición pasa por los mismos permisos: sin tratar al paciente, otro paciente u otro espacio', async () => {
    const [s, other] = [await space(), await space()];
    await staff(s, { body: TEXT }, KEY);
    const status = (actor: any, ws: string, dto: any = { body: TEXT }) => new MessagesService(prisma as any).send(ws, actor, s.conversationId, dto, KEY).then(() => 200, (e) => e.getStatus());
    expect(await status(s.therapist, s.ws, { body: TEXT, patientId: 'otro' })).toBe(409);
    expect(await status(other.therapist, other.ws)).toBe(404);
    expect(await status(await member(s.ws), s.ws)).toBe(403);
    expect(await status({ ...s.therapist, role: 'ASSISTANT' }, s.ws)).toBe(403);
    await prisma.clinicalProcess.update({ where: { id: s.processId }, data: { status: 'CLOSED', endedAt: new Date() } });
    expect(await status(s.therapist, s.ws)).toBe(403);
    expect(await totals(s)).toEqual(times(1));
  });

  it('portal: la respuesta al enviar y al repetir lleva los mismos campos que el hilo, y ninguno más', async () => {
    const s = await space();
    const dto = { body: TEXT, attachmentName: 'adjunto-ficticio.pdf', attachmentKey: 'ref-ficticia', mimeType: 'application/pdf' };
    const first = await portal(s, dto, KEY);
    await new MessagesService(prisma as any).thread(s.ws, s.therapist, s.conversationId);
    expect((await prisma.message.findUniqueOrThrow({ where: { id: first.id } })).readByProfessionalAt).not.toBeNull();
    const again = await portal(s, dto, KEY);
    const [inThread] = (await new MessagesService(prisma as any).portalThread(s.portal))!.messages;
    for (const message of [first, again, await portal(s, dto)]) {
      expect(Object.keys(message).sort()).toEqual(['attachmentName', 'body', 'createdAt', 'id', 'mimeType', 'readByPatientAt', 'senderType']);
    }
    expect(again).toEqual(first);
    expect(again).toEqual(inThread);
  });

  it('portal: si el profesional bloquea las respuestas, la repetición también se rechaza', async () => {
    const s = await space();
    await portal(s, { body: TEXT }, KEY);
    await prisma.conversation.update({ where: { id: s.conversationId }, data: { patientCanReply: false } });
    await expect(portal(s, { body: TEXT }, KEY)).rejects.toMatchObject({ status: 403 });
  });

  describe('por HTTP', () => {
    let app: INestApplication;
    let s: Space;
    beforeAll(async () => {
      const as = (assign: (req: any) => void) => ({ canActivate: (context: any) => { assign(context.switchToHttp().getRequest()); return true; } });
      const moduleRef = await Test.createTestingModule({ controllers: [MessagesController], providers: [{ provide: MessagesService, useValue: new MessagesService(prisma as any) }] })
        .overrideGuard(JwtAuthGuard).useValue(as((req) => { req.user = s.therapist; }))
        .overrideGuard(PortalGuard).useValue(as((req) => { req.portalUser = s.portal; }))
        .overrideGuard(CsrfGuard).useValue(as(() => undefined)).overrideGuard(PortalCsrfGuard).useValue(as(() => undefined))
        .compile();
      app = moduleRef.createNestApplication({ logger: false });
      app.enableCors(buildCorsDelegate({ WEB_ORIGIN: 'https://app.example.test' } as any));
      app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
      await app.listen(0, '127.0.0.1');
    });
    beforeEach(async () => { s = await space(); });
    afterAll(() => app?.close());

    it.each([['equipo', () => `/messages/${s.conversationId}`], ['portal', () => '/portal/messages']])('%s: la cabecera evita el duplicado; sin ella se envía como siempre', async (_name, path) => {
      const post = (key?: string) => { const r = request(app.getHttpServer()).post(path()); return (key === undefined ? r : r.set('Idempotency-Key', key)).send({ body: TEXT }); };
      const [first, second] = [await post(KEY), await post(KEY)];
      expect([first.status, second.status]).toEqual([201, 201]);
      expect(second.body).toEqual(first.body);
      expect(await totals(s)).toEqual(times(1));
      expect((await post()).status).toBe(201);
      expect((await post()).status).toBe(201);
      expect(await totals(s)).toEqual(times(3));
      expect((await post('corta')).status).toBe(400);
      expect(await totals(s)).toEqual(times(3));
    });

    it('el navegador puede mandar la cabecera desde la web', async () => {
      const res = await request(app.getHttpServer()).options('/portal/messages').set('Origin', 'https://app.example.test').set('Access-Control-Request-Method', 'POST').set('Access-Control-Request-Headers', 'content-type,idempotency-key,x-csrf-token');
      expect(res.headers['access-control-allow-headers']).toContain('idempotency-key');
    });
  });
});
