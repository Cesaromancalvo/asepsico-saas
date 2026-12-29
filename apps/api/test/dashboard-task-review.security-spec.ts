import { ForbiddenException } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { DashboardService } from '../src/dashboard/dashboard.service';
import { MessagesService } from '../src/messages/messages.service';
import { encryptField } from '../src/common/crypto/field-encryption';

/**
 * Condición de Argos para «Tareas por revisar» (/follow-up/revisar): los avisos TASK_REVIEW de
 * GET /dashboard (nombre del paciente y un texto fijo, nunca el título de la tarea) solo llegan a quien TRATA al paciente.
 *  - ASSISTANT: 403, sin tocar tareas ni mensajes.
 *  - OWNER/ADMIN no clínico (isClinician=false): `attention` sin TASK_REVIEW y pendingReviews=0,
 *    aunque haya tareas entregadas en su espacio (incluso si figura como terapeuta de un proceso
 *    activo por datos antiguos).
 *  - Control: el THERAPIST que trata al paciente sí recibe su aviso, y solo el suyo.
 * Datos 100 % ficticios.
 */

const TASK_TITLE_MARK = 'MARK-TAREA-ENTREGADA-FICTICIA';

describe('Dashboard: ASSISTANT no recibe avisos de tareas', () => {
  it('GET /dashboard como ASSISTANT → 403 sin consultar tareas, mensajes ni sesiones', async () => {
    const prisma: any = {
      workspaceMember: { findFirst: jest.fn() },
      session: { findMany: jest.fn(), count: jest.fn() },
      patient: { count: jest.fn(), findMany: jest.fn() },
      therapeuticTask: { findMany: jest.fn(async () => [{ id: 't1', title: TASK_TITLE_MARK, patient: { id: 'p1', firstName: 'P', lastName: 'F' } }]) },
      message: { findMany: jest.fn() },
    };
    const assistant = { sub: 'u-assistant', role: 'ASSISTANT', workspaceId: 'ws-1', email: 'recepcion@example.com' } as any;
    await expect(new DashboardService(prisma).get(assistant)).rejects.toBeInstanceOf(ForbiddenException);
    expect(prisma.therapeuticTask.findMany).not.toHaveBeenCalled();
    expect(prisma.message.findMany).not.toHaveBeenCalled();
    expect(prisma.session.findMany).not.toHaveBeenCalled();
  });
});

// -----------------------------------------------------------------------------------------------
/**
 * Contra PostgreSQL REAL: el filtro de tareas es un `where` de Prisma y solo una BD de verdad dice
 * si deja pasar filas. Solo con RACE_DATABASE_URL hacia una base DESECHABLE ya migrada; con
 * RACE_DATABASE_REQUIRED=1 su ausencia hace fallar la suite. Escribe datos ficticios y no los borra.
 */
const url = process.env.RACE_DATABASE_URL;
if (process.env.RACE_DATABASE_REQUIRED === '1' && !url) {
  throw new Error('RACE_DATABASE_REQUIRED=1 pero RACE_DATABASE_URL no está definida: el test del dashboard no puede omitirse aquí.');
}
const describeDb = url ? describe : describe.skip;

describeDb('Dashboard: TASK_REVIEW solo para quien trata (PostgreSQL real)', () => {
  jest.setTimeout(60_000);
  let prisma: PrismaClient;
  const run = `dash-review-${Date.now()}`;
  let workspaceId: string;
  const ids: Record<'owner' | 'admin' | 'therapist' | 'assistant', string> = { owner: '', admin: '', therapist: '', assistant: '' };
  let treatedPatientId: string;
  let legacyPatientId: string;
  const actor = (key: keyof typeof ids, role: string) => ({ sub: ids[key], role, workspaceId, email: `${run}-${key}@example.com` }) as any;

  beforeAll(async () => {
    prisma = new PrismaClient({ datasourceUrl: url });
    const workspace = await prisma.workspace.create({ data: { name: `Consulta ficticia ${run}` } });
    workspaceId = workspace.id;
    const members: Array<[keyof typeof ids, 'OWNER' | 'ADMIN' | 'THERAPIST' | 'ASSISTANT', boolean]> = [
      ['owner', 'OWNER', false], ['admin', 'ADMIN', false], ['therapist', 'THERAPIST', true], ['assistant', 'ASSISTANT', false],
    ];
    for (const [key, role, isClinician] of members) {
      const user = await prisma.user.create({ data: { email: `${run}-${key}@example.com`, passwordHash: 'hash-ficticio', firstName: `Nombre-${key}`, lastName: 'Ficticio' } });
      await prisma.workspaceMember.create({ data: { workspaceId, userId: user.id, role, isClinician } });
      ids[key] = user.id;
    }
    const treated = await prisma.patient.create({ data: { workspaceId, firstName: 'Paciente', lastName: 'Tratado' } });
    await prisma.clinicalProcess.create({ data: { workspaceId, patientId: treated.id, therapistId: ids.therapist, title: 'Proceso ficticio' } });
    // Datos antiguos: el OWNER no clínico figura como terapeuta de un proceso ACTIVO. Ni así.
    const legacy = await prisma.patient.create({ data: { workspaceId, firstName: 'Paciente', lastName: 'Heredado' } });
    await prisma.clinicalProcess.create({ data: { workspaceId, patientId: legacy.id, therapistId: ids.owner, title: 'Proceso ficticio heredado' } });
    treatedPatientId = treated.id; legacyPatientId = legacy.id;
    for (const patientId of [treated.id, legacy.id]) {
      await prisma.therapeuticTask.create({ data: { patientId, title: encryptField(`${TASK_TITLE_MARK}-${patientId}`)!, status: 'SUBMITTED', submittedAt: new Date() } });
    }
    expect(await prisma.therapeuticTask.count({ where: { status: 'SUBMITTED', patient: { workspaceId } } })).toBe(2);
  });

  afterAll(async () => { await prisma?.$disconnect(); });

  it.each([['OWNER', 'owner'], ['ADMIN', 'admin']] as const)('%s no clínico: attention sin TASK_REVIEW y pendingReviews 0 con tareas entregadas', async (role, key) => {
    const result: any = await new DashboardService(prisma as any).get(actor(key, role));
    expect(Array.isArray(result.attention)).toBe(true);
    expect(result.attention.filter((item: any) => item.type === 'TASK_REVIEW')).toEqual([]);
    expect(result.summary.pendingReviews).toBe(0);
    expect(JSON.stringify(result)).not.toContain(TASK_TITLE_MARK);
  });

  it('ASSISTANT → 403 también contra la BD real', async () => {
    await expect(new DashboardService(prisma as any).get(actor('assistant', 'ASSISTANT'))).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('control: el THERAPIST que trata recibe solo el aviso de su paciente, sin el título de la tarea', async () => {
    const result: any = await new DashboardService(prisma as any).get(actor('therapist', 'THERAPIST'));
    const reviews = result.attention.filter((item: any) => item.type === 'TASK_REVIEW');
    expect(reviews).toHaveLength(1);
    expect(reviews[0].href).toBe(`/patients/${treatedPatientId}/tasks`);
    expect(reviews[0].subtitle).toBe('Entregada, pendiente de revisar');
    const { title } = await prisma.therapeuticTask.findFirstOrThrow({ where: { patientId: treatedPatientId } });
    for (const secret of [TASK_TITLE_MARK, title, 'enc:v']) expect(JSON.stringify(result)).not.toContain(secret);
    expect(JSON.stringify(result)).not.toContain(legacyPatientId);
    expect(result.summary.pendingReviews).toBe(1);
  });

  it('mensajes sin leer: solo los que se ven al abrir el hilo, y sin su texto', async () => {
    const DAY = 86_400_000;
    const ago = (days: number) => new Date(Date.now() - days * DAY);
    const patient = await prisma.patient.create({ data: { workspaceId, firstName: 'Paciente', lastName: 'Con dos procesos' } });
    // Un proceso cerrado, un hueco sin tratamiento y el proceso activo de ahora.
    await prisma.clinicalProcess.create({ data: { workspaceId, patientId: patient.id, therapistId: ids.therapist, title: 'Proceso ficticio cerrado', status: 'CLOSED', createdAt: ago(40), endedAt: ago(30) } });
    await prisma.clinicalProcess.create({ data: { workspaceId, patientId: patient.id, therapistId: ids.therapist, title: 'Proceso ficticio actual', createdAt: ago(10) } });
    const conversation = await prisma.conversation.create({ data: { workspaceId, patientId: patient.id } });
    const message = (text: string, days: number) => prisma.message.create({ data: { conversationId: conversation.id, senderType: 'PATIENT', body: encryptField(text)!, createdAt: ago(days) } });
    const therapist = actor('therapist', 'THERAPIST');
    const panel = async () => {
      const result: any = await new DashboardService(prisma as any).get(therapist);
      return { result, unread: result.summary.unreadMessages, shown: result.attention.filter((item: any) => item.type === 'MESSAGE').map((item: any) => item.id) };
    };

    const outside = [await message('Texto ficticio anterior', 50), await message('Texto ficticio del hueco', 20)];
    expect(await panel()).toMatchObject({ unread: 0, shown: [] });

    const inside = [await message('Texto ficticio del cerrado', 35), await message('Texto ficticio actual', 1)];
    const { result, unread, shown } = await panel();
    expect(unread).toBe(2);
    expect(shown.sort()).toEqual(inside.map((m) => `message-${m.id}`).sort());
    const out = JSON.stringify(result);
    for (const m of [...outside, ...inside]) expect(out).not.toContain(m.body);
    for (const m of outside) expect(out).not.toContain(m.id);
    expect(out).not.toMatch(/Texto ficticio|enc:v/);

    // Lo mismo que anuncia la bandeja y que enseña el hilo.
    const messages = new MessagesService(prisma as any);
    expect((await messages.list(workspaceId, therapist)).find((row: any) => row.id === conversation.id)!.unreadCount).toBe(2);
    expect((await messages.thread(workspaceId, therapist, conversation.id)).messages.map((m: any) => m.id)).toEqual(inside.map((m) => m.id));
    expect(await panel()).toMatchObject({ unread: 0, shown: [] });

    // Quien no trata no recibe ninguno, aunque los haya.
    await message('Texto ficticio posterior', 0);
    for (const [key, role] of [['owner', 'OWNER'], ['admin', 'ADMIN']] as const) {
      expect((await new DashboardService(prisma as any).get(actor(key, role)) as any).summary.unreadMessages).toBe(0);
    }
  });
});
