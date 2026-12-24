import { PrismaClient } from '@prisma/client';
import { encryptField } from '../src/common/crypto/field-encryption';
import { DashboardService } from '../src/dashboard/dashboard.service';
import { MessagesService } from '../src/messages/messages.service';

/**
 * Lectura de mensajes contra PostgreSQL REAL: abrir la conversación marca como leídos solo los mensajes
 * que devuelve. Como los demás *-db: solo con RACE_DATABASE_URL (BD DESECHABLE ya migrada); con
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
});
