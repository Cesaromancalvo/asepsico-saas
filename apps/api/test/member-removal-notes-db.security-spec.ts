import { ValidationPipe } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { hash } from 'bcryptjs';
import { decryptField, encryptField } from '../src/common/crypto/field-encryption';
import { DashboardService } from '../src/dashboard/dashboard.service';
import { UpdateTherapeuticTaskDto } from '../src/patients/dto/update-therapeutic-task.dto';
import { PatientAccessService } from '../src/patients/patient-access.service';
import { PatientCoreService } from '../src/patients/patient-core.service';
import { PatientRecordsService } from '../src/patients/patient-records.service';
import { PatientTasksService } from '../src/patients/patient-tasks.service';
import { PortalBookingService } from '../src/scheduling/portal-booking.service';
import { ClinicalProcessesService } from '../src/clinical-processes/clinical-processes.service';
import { PatientAgendaService } from '../src/sessions/patient-agenda.service';
import { SessionsService } from '../src/sessions/sessions.service';
import { ExportsService } from '../src/exports/exports.service';
import { MessagesService } from '../src/messages/messages.service';
import { MemberRemovalService } from '../src/workspace-members/member-removal.service';

/**
 * Notas de las citas contra PostgreSQL REAL: la baja de un profesional archiva sus resúmenes internos
 * y las vistas administrativas no cambian al guardar una nota. Como los demás *-db: solo con
 * RACE_DATABASE_URL (BD DESECHABLE ya migrada); con RACE_DATABASE_REQUIRED=1 su ausencia hace fallar la
 * suite. Datos 100 % ficticios.
 */
const url = process.env.RACE_DATABASE_URL;
if (process.env.RACE_DATABASE_REQUIRED === '1' && !url) {
  throw new Error('RACE_DATABASE_REQUIRED=1 pero RACE_DATABASE_URL no está definida: este test no puede omitirse aquí.');
}
const describeDb = url ? describe : describe.skip;
jest.setTimeout(120_000);

const run = `member-notes-${Date.now()}`;
const SUMMARY = 'Resumen interno ficticio';
const PASSWORD = 'contrasena-ficticia-123';
const HOUR = 3_600_000;

describeDb('Notas de las citas: baja y vistas administrativas (PostgreSQL real)', () => {
  let prisma: PrismaClient;
  let n = 0;
  beforeAll(() => { prisma = new PrismaClient({ datasourceUrl: url }); });
  afterAll(async () => { await prisma?.$disconnect(); });

  async function space() {
    const ws = (await prisma.workspace.create({ data: { name: `Consulta ficticia ${run}-${++n}` } })).id;
    const user = async (role: string, isClinician = role === 'THERAPIST') => {
      const u = await prisma.user.create({ data: { email: `u${++n}-${run}@example.test`, passwordHash: 'hash-ficticio', firstName: role, lastName: 'Ficticio' } });
      await prisma.workspaceMember.create({ data: { workspaceId: ws, userId: u.id, role: role as any, isClinician } });
      return { sub: u.id, workspaceId: ws, role, email: u.email } as any;
    };
    const [owner, reception, leaving, target] = [await user('OWNER'), await user('ASSISTANT'), await user('THERAPIST'), await user('THERAPIST')];
    const patient = await prisma.patient.create({ data: { workspaceId: ws, firstName: 'Paciente', lastName: 'Ficticio' } });
    const process = await prisma.clinicalProcess.create({ data: { workspaceId: ws, patientId: patient.id, therapistId: leaving.sub, title: 'Proceso ficticio' } });
    const session = (startsAt: Date, data: any = {}) => prisma.session.create({
      data: { workspaceId: ws, patientId: patient.id, therapistId: leaving.sub, clinicalProcessId: process.id, startsAt, endsAt: new Date(startsAt.getTime() + 50 * 60_000), ...data },
    });
    return { ws, owner, reception, leaving, target, patientId: patient.id, processId: process.id, session };
  }
  const inDays = (days: number, hour = 0) => new Date(Date.now() + days * 24 * HOUR + hour * HOUR);
  const removal = () => new MemberRemovalService(prisma as any);
  const sessions = () => new SessionsService(prisma as any);

  it('todas las citas futuras pasan al destino, también las que no tienen proceso, y el resumen queda con su autor', async () => {
    const s = await space();
    const cipher = encryptField(SUMMARY)!;
    const future = [
      await s.session(inDays(3)), await s.session(inDays(4), { internalSummary: cipher, notes: encryptField('Nota ficticia') }),
      await s.session(inDays(5), { clinicalProcessId: null, internalSummary: cipher }), await s.session(inDays(6), { clinicalProcessId: null }),
    ];
    const past = await s.session(inDays(-3), { status: 'COMPLETED', internalSummary: cipher });
    const result = await removal().remove(s.ws, s.owner, s.leaving.sub, { reassignToUserId: s.target.sub });
    expect(result.reassignment).toEqual({ toUserId: s.target.sub, processes: 1, futureSessions: 4 });
    expect(result.pending.futureSessions).toBe(0);

    const rows = await prisma.session.findMany({ where: { id: { in: future.map((f) => f.id) } } });
    expect(rows).toHaveLength(4);
    for (const row of rows) expect(row).toMatchObject({ therapistId: s.target.sub, internalSummary: null });
    // Escritas a la vez: la fecha de la fila tampoco las distingue.
    expect(new Set(rows.map((r) => r.updatedAt.getTime())).size).toBe(1);
    expect(await prisma.session.findUnique({ where: { id: past.id } })).toMatchObject({ therapistId: s.leaving.sub, internalSummary: cipher });

    const archived = await prisma.sessionPrivateNote.findMany({ where: { workspaceId: s.ws }, orderBy: { sessionId: 'asc' } });
    expect(archived.map((a) => a.sessionId)).toEqual([future[1].id, future[2].id].sort());
    for (const a of archived) { expect(a).toMatchObject({ authorId: s.leaving.sub, notes: cipher }); expect(decryptField(a.notes)).toBe(SUMMARY); }

    const views = [
      ...(await Promise.all(future.map((f) => sessions().get(s.ws, s.target, f.id)))),
      await new ClinicalProcessesService(prisma as any).get(s.ws, s.target, s.processId),
      await sessions().list(s.ws, s.reception, {} as any), await sessions().list(s.ws, s.owner, {} as any),
    ];
    expect(JSON.stringify(views)).not.toContain(SUMMARY);
  });

  it('si el archivado falla en la BD, se deshace toda la baja', async () => {
    const s = await space();
    const kept = await s.session(inDays(3), { internalSummary: encryptField(SUMMARY) });
    const failing = prisma.$extends({ query: { sessionPrivateNote: { async create() { throw new Error('fallo ficticio'); } } } });
    await expect(new MemberRemovalService(failing as any).remove(s.ws, s.owner, s.leaving.sub, { reassignToUserId: s.target.sub })).rejects.toThrow('fallo ficticio');
    expect(await prisma.session.findUnique({ where: { id: kept.id } })).toEqual(kept);
    expect(await prisma.workspaceMember.findFirst({ where: { workspaceId: s.ws, userId: s.leaving.sub } })).toMatchObject({ status: 'ACTIVE' });
    expect(await prisma.clinicalProcess.findUnique({ where: { id: s.processId } })).toMatchObject({ therapistId: s.leaving.sub });
    expect(await prisma.auditLog.count({ where: { workspaceId: s.ws } })).toBe(0);
  });

  it('si la cita cambia de profesional mientras el anterior guarda, no se escribe nada en ella', async () => {
    const s = await space();
    const row = await s.session(inDays(3));
    // La baja termina justo entre la comprobación de permisos y la escritura de la nota.
    const interleaved = prisma.$extends({ query: { session: { async updateMany({ args, query }) {
      await removal().remove(s.ws, s.owner, s.leaving.sub, { reassignToUserId: s.target.sub });
      return query(args);
    } } } });
    await expect(new SessionsService(interleaved as any).updateNotes(s.ws, s.leaving, row.id, { internalSummary: SUMMARY } as any)).rejects.toMatchObject({ status: 404 });
    expect(await prisma.session.findUnique({ where: { id: row.id } })).toMatchObject({ therapistId: s.target.sub, internalSummary: null });
    expect(await prisma.auditLog.count({ where: { workspaceId: s.ws, action: 'SESSION_NOTES_UPDATED' } })).toBe(0);
  });

  it('si el proceso cambia de profesional o de estado mientras se edita, 409 y no se escribe nada en él', async () => {
    const processes = (change: () => Promise<unknown>) => new ClinicalProcessesService(prisma.$extends({ query: { clinicalProcess: { async updateMany({ args, query }) {
      await change();
      return query(args);
    } } } }) as any);
    const s = await space();
    const edit = (service: ClinicalProcessesService) => service.update(s.ws, s.leaving, s.processId, { internalNotes: SUMMARY, title: 'Título nuevo ficticio' } as any);
    await expect(edit(processes(() => prisma.clinicalProcess.update({ where: { id: s.processId }, data: { status: 'CLOSED' } })))).rejects.toMatchObject({ status: 409 });
    await prisma.clinicalProcess.update({ where: { id: s.processId }, data: { status: 'ACTIVE' } });
    await expect(edit(processes(() => removal().remove(s.ws, s.owner, s.leaving.sub, { reassignToUserId: s.target.sub })))).rejects.toMatchObject({ status: 409 });
    expect(await prisma.clinicalProcess.findUnique({ where: { id: s.processId } })).toMatchObject({ therapistId: s.target.sub, internalNotes: null, title: 'Proceso ficticio' });
    expect(await prisma.auditLog.count({ where: { workspaceId: s.ws, action: 'CLINICAL_PROCESS_UPDATED' } })).toBe(0);
  });

  it('bajas anteriores: reassign recoge las citas cuyo proceso abierto ya es del destino, sin tocar otro espacio', async () => {
    const s = await space();
    const other = await space();
    const cipher = encryptField(SUMMARY)!;
    const kept = [await s.session(inDays(3), { internalSummary: cipher }), await s.session(inDays(4))];
    const closed = await prisma.clinicalProcess.create({ data: { workspaceId: s.ws, patientId: s.patientId, therapistId: s.target.sub, title: 'Cerrado ficticio', status: 'CLOSED' } });
    const untouched = [await s.session(inDays(5), { clinicalProcessId: closed.id }), await s.session(inDays(-2)), await s.session(inDays(6), { status: 'CANCELLED' }), await other.session(inDays(3), { therapistId: s.leaving.sub, internalSummary: cipher })];
    await prisma.workspaceMember.updateMany({ where: { workspaceId: s.ws, userId: s.leaving.sub }, data: { status: 'REMOVED', removedAt: new Date() } });
    await prisma.clinicalProcess.update({ where: { id: s.processId }, data: { therapistId: s.target.sub } });
    const result = await removal().reassignWork(s.ws, s.owner, s.leaving.sub, { toUserId: s.target.sub });
    expect(result.reassignment).toEqual({ toUserId: s.target.sub, processes: 0, futureSessions: 2 });
    for (const k of kept) expect(await prisma.session.findUnique({ where: { id: k.id } })).toMatchObject({ therapistId: s.target.sub, internalSummary: null });
    for (const u of untouched) expect(await prisma.session.findUnique({ where: { id: u.id } })).toEqual(u);
    expect(await prisma.sessionPrivateNote.findMany({ where: { workspaceId: s.ws } })).toEqual([expect.objectContaining({ sessionId: kept[0].id, authorId: s.leaving.sub, notes: cipher })]);
    expect(await prisma.sessionPrivateNote.count({ where: { workspaceId: other.ws } })).toBe(0);
  });

  it('citas de una misma serie, con y sin resumen: tras «Pasar a otra persona», recepción y titular reciben filas iguales', async () => {
    const s = await space();
    const seriesId = `serie-${run}`;
    for (let i = 0; i < 4; i += 1) await s.session(inDays(3 + 7 * i), { seriesId, internalSummary: i % 2 ? encryptField(SUMMARY) : null });
    await removal().remove(s.ws, s.owner, s.leaving.sub, {});
    const result = await removal().reassignWork(s.ws, s.owner, s.leaving.sub, { toUserId: s.target.sub });
    expect(result.reassignment).toEqual({ toUserId: s.target.sub, processes: 1, futureSessions: 4 });
    for (const actor of [s.reception, s.owner]) {
      const list: any = await sessions().list(s.ws, actor, {} as any);
      const rows = (list.data ?? list).map(({ id, startsAt, endsAt, createdAt, ...row }: any) => JSON.stringify(row));
      expect(rows).toHaveLength(4);
      expect(new Set(rows).size).toBe(1);
      expect(JSON.parse(rows[0])).toMatchObject({ seriesId, therapistId: s.target.sub });
    }
  });

  it('bajas anteriores: elegir a alguien que no lleva el proceso no mueve esas citas ni archiva nada, y siguen contando como pendientes', async () => {
    const s = await space();
    const kept = await s.session(inDays(3), { internalSummary: encryptField(SUMMARY) });
    await prisma.workspaceMember.updateMany({ where: { workspaceId: s.ws, userId: s.leaving.sub }, data: { status: 'REMOVED', removedAt: new Date() } });
    await prisma.clinicalProcess.update({ where: { id: s.processId }, data: { therapistId: s.target.sub } });
    const third = await prisma.user.create({ data: { email: `tercera-${++n}-${run}@example.test`, passwordHash: 'hash-ficticio', firstName: 'Tercera', lastName: 'Ficticia' } });
    await prisma.workspaceMember.create({ data: { workspaceId: s.ws, userId: third.id, role: 'THERAPIST', isClinician: true } });
    const result = await removal().reassignWork(s.ws, s.owner, s.leaving.sub, { toUserId: third.id });
    expect(result.reassignment).toEqual({ toUserId: third.id, processes: 0, futureSessions: 0 });
    expect(result.pending.futureSessions).toBe(1);
    expect(await prisma.session.findUnique({ where: { id: kept.id } })).toEqual(kept);
    expect(await prisma.sessionPrivateNote.count({ where: { workspaceId: s.ws } })).toBe(0);
  });

  it('una nota guardada a la vez que la reasignación nunca queda a la vista del destino', async () => {
    for (let i = 0; i < 8; i += 1) {
      const s = await space();
      const row = await s.session(inDays(3), i % 2 ? { internalSummary: encryptField(SUMMARY) } : {});
      await Promise.allSettled([
        sessions().updateNotes(s.ws, s.leaving, row.id, { internalSummary: `${SUMMARY} nuevo` } as any),
        removal().remove(s.ws, s.owner, s.leaving.sub, { reassignToUserId: s.target.sub }),
      ]);
      const after = await prisma.session.findUniqueOrThrow({ where: { id: row.id } });
      if (after.therapistId === s.target.sub) expect(after.internalSummary).toBeNull();
      else expect(after.internalSummary).not.toBeNull();
    }
  });

  it('otro espacio: la baja en uno no toca las citas del mismo profesional en el otro', async () => {
    const a = await space();
    const b = await space();
    await prisma.workspaceMember.create({ data: { workspaceId: b.ws, userId: a.leaving.sub, role: 'THERAPIST', isClinician: true } });
    const foreign = await b.session(inDays(3), { therapistId: a.leaving.sub, clinicalProcessId: null, internalSummary: encryptField(SUMMARY) });
    await a.session(inDays(4), { internalSummary: encryptField(SUMMARY) });
    await removal().remove(a.ws, a.owner, a.leaving.sub, { reassignToUserId: a.target.sub });
    expect(await prisma.session.findUnique({ where: { id: foreign.id } })).toEqual(foreign);
    expect(await prisma.sessionPrivateNote.count({ where: { workspaceId: b.ws } })).toBe(0);
  });

  it('guardar una nota no cambia lo que reciben recepción ni la administración: agenda, cita, ficha y panel', async () => {
    const s = await space();
    const today = new Date(); today.setHours(12, 0, 0, 0);
    const row = await s.session(today);
    await s.session(inDays(5));
    const snapshot = async () => {
      const out: unknown[] = [];
      for (const actor of [s.reception, s.owner]) {
        out.push(
          await sessions().list(s.ws, actor, {} as any), await sessions().get(s.ws, actor, row.id),
          await new PatientAgendaService(prisma as any).agenda(s.ws, actor, s.patientId),
          await new PatientCoreService(prisma as any).list(s.ws, actor, {} as any), await new PatientCoreService(prisma as any).get(s.ws, actor, s.patientId),
        );
      }
      const { sessions: rows, nextSession } = await new DashboardService(prisma as any).get(s.owner);
      return JSON.stringify([...out, rows, nextSession?.id === row.id ? null : nextSession]);
    };
    const before = await snapshot();
    expect(JSON.parse(before)[10]).toHaveLength(1);
    await new Promise((resolve) => setTimeout(resolve, 20));
    await sessions().updateNotes(s.ws, s.leaving, row.id, { notes: 'Nota ficticia', internalSummary: SUMMARY } as any);
    expect((await prisma.session.findUniqueOrThrow({ where: { id: row.id } })).updatedAt.getTime()).toBeGreaterThan(row.updatedAt.getTime());
    expect(await snapshot()).toBe(before);
  });

  describe('dos procesos activos del mismo paciente', () => {
    const processes = () => new ClinicalProcessesService(prisma as any);
    const patients = () => new PatientCoreService(prisma as any);
    const setPassword = async (id: string) => prisma.user.update({ where: { id }, data: { passwordHash: await hash(PASSWORD, 4) } });
    /** El proceso de `leaving` es el más antiguo; el de `target`, el más reciente. */
    async function twoActive() {
      const s = await space();
      await prisma.clinicalProcess.update({ where: { id: s.processId }, data: { createdAt: inDays(-60) } });
      const recent = await prisma.clinicalProcess.create({ data: { workspaceId: s.ws, patientId: s.patientId, therapistId: s.target.sub, title: 'Reciente ficticio', createdAt: inDays(-30) } });
      await prisma.conversation.create({ data: { workspaceId: s.ws, patientId: s.patientId } });
      return { ...s, recentId: recent.id };
    }

    it('guardar una nota interna no cambia listado de procesos, pacientes, ficha ni bandeja para titular y recepción', async () => {
      const s = await twoActive();
      // Las vistas a las que un rol no entra cuentan como su código de error.
      const status = (p: Promise<unknown>) => p.catch((e) => e.status);
      const views = async (actor: any) => ({
        processes: await status(processes().list(s.ws, actor, {} as any)) as any,
        patients: await patients().list(s.ws, actor, {} as any) as any,
        patient: await patients().get(s.ws, actor, s.patientId) as any,
        inbox: await status(new MessagesService(prisma as any).list(s.ws, actor)) as any,
      });
      const before = { owner: await views(s.owner), reception: await views(s.reception) };
      expect(before.owner.processes.data.map((p: any) => p.id)).toEqual([s.recentId, s.processId]);
      expect(before.owner.patient.summary.allProcesses.map((p: any) => p.id)).toEqual([s.recentId, s.processId]);
      expect(before.owner.inbox[0].therapist.id).toBe(s.target.sub);
      expect(before.reception.processes).toBe(403);
      expect(before.reception.inbox).toBe(403);
      for (const v of [before.owner, before.reception]) {
        expect(v.patients.data[0].summary.activeProcess.id).toBe(s.recentId);
        expect(v.patient.summary.activeProcess.id).toBe(s.recentId);
      }
      expect(JSON.stringify([before.owner.processes, before.owner.patient.summary.allProcesses])).not.toContain('updatedAt');

      const row = await prisma.clinicalProcess.findUniqueOrThrow({ where: { id: s.processId } });
      await new Promise((resolve) => setTimeout(resolve, 20));
      await processes().update(s.ws, s.leaving, s.processId, { internalNotes: SUMMARY } as any);
      const saved = await prisma.clinicalProcess.findUniqueOrThrow({ where: { id: s.processId } });
      expect(saved.updatedAt.getTime()).toBeGreaterThan(row.updatedAt.getTime());
      expect({ owner: await views(s.owner), reception: await views(s.reception) }).toEqual(before);
    });

    it('con la misma fecha de alta, el orden sigue siendo fijo', async () => {
      const s = await twoActive();
      await prisma.clinicalProcess.updateMany({ where: { workspaceId: s.ws }, data: { createdAt: inDays(-10) } });
      const expected = [s.processId, s.recentId].sort().reverse();
      for (const id of [s.processId, s.recentId]) {
        await prisma.clinicalProcess.update({ where: { id }, data: { updatedAt: new Date() } });
        expect((await processes().list(s.ws, s.owner, {} as any)).data.map((p: any) => p.id)).toEqual(expected);
      }
    });

    it('un proceso antiguo reactivado sale primero, por delante de otro más reciente que ya no está activo', async () => {
      const s = await twoActive();
      await prisma.clinicalProcess.update({ where: { id: s.recentId }, data: { therapistId: s.leaving.sub } });
      await processes().changeStatus(s.ws, s.leaving, s.processId, 'PAUSED');
      const first = async () => [
        (await processes().list(s.ws, s.owner, {} as any)).data[0].id,
        ((await patients().list(s.ws, s.owner, {} as any)) as any).data[0].summary,
        ((await patients().get(s.ws, s.owner, s.patientId)) as any).summary.allProcesses[0].id,
      ];
      expect((await first())[0]).toBe(s.recentId);
      await processes().changeStatus(s.ws, s.leaving, s.processId, 'ACTIVE');
      await processes().changeStatus(s.ws, s.leaving, s.recentId, 'PAUSED');
      const [listed, summary, detail] = await first();
      expect([listed, detail]).toEqual([s.processId, s.processId]);
      expect(JSON.stringify(summary)).toContain(s.processId);
      expect(JSON.stringify(summary)).not.toContain(s.recentId);
    });

    it('el detalle del proceso y de la cita solo da updatedAt a su autor', async () => {
      const s = await twoActive();
      const own = await s.session(inDays(2));
      const other = await s.session(inDays(3), { therapistId: s.target.sub });
      const asAuthor: any = await processes().get(s.ws, s.leaving, s.processId);
      const asColleague: any = await processes().get(s.ws, s.target, s.processId);
      expect(asAuthor).toHaveProperty('updatedAt');
      expect(asColleague).not.toHaveProperty('updatedAt');
      expect(asColleague).not.toHaveProperty('internalNotes');
      for (const view of [asAuthor, asColleague]) expect(view).not.toHaveProperty('hasPreviousAuthorNotes');
      const dated = (view: any) => view.sessions.filter((row: any) => 'updatedAt' in row).map((row: any) => row.id);
      expect(dated(asAuthor)).toEqual([own.id]);
      expect(dated(asColleague)).toEqual([other.id]);
      expect(await sessions().get(s.ws, s.leaving, own.id)).toHaveProperty('updatedAt');
      expect(await sessions().get(s.ws, s.target, own.id)).not.toHaveProperty('updatedAt');
      // Tampoco la respuesta administrativa al editar o cambiar de estado un proceso ajeno.
      expect(await processes().update(s.ws, s.owner, s.processId, { frequency: 'Quincenal' } as any)).not.toHaveProperty('updatedAt');
      expect(await processes().changeStatus(s.ws, s.owner, s.processId, 'PAUSED')).not.toHaveProperty('updatedAt');
    });

    it('la exportación administrativa es la misma antes y después de guardar una nota interna ajena', async () => {
      const s = await twoActive();
      await setPassword(s.owner.sub);
      const exported = async (): Promise<any> => {
        const out: any = await new ExportsService(prisma as any).exportWorkspace(s.owner, PASSWORD);
        return { ...out, generatedAt: null, recentAuditLogs: out.recentAuditLogs.filter((a: any) => a.action !== 'WORKSPACE_DATA_EXPORTED') };
      };
      await processes().update(s.ws, s.owner, s.processId, { frequency: 'Semanal' } as any);
      const before = await exported();
      await processes().update(s.ws, s.leaving, s.processId, { internalNotes: SUMMARY } as any);
      expect(await exported()).toEqual(before);

      // Edición mixta: sale el resto de campos. Lo editado por quien exporta sale completo.
      await processes().update(s.ws, s.leaving, s.processId, { title: 'Otro título ficticio', internalNotes: SUMMARY } as any);
      const log = (actorId: string, updatedFields: string[]) => prisma.auditLog.create({ data: { workspaceId: s.ws, actorId, action: 'CLINICAL_PROCESS_UPDATED', entityType: 'ClinicalProcess', entityId: s.processId, metadata: { updatedFields } } });
      await log(s.owner.sub, ['internalNotes']);
      const fields = (await exported()).recentAuditLogs.filter((a: any) => a.action === 'CLINICAL_PROCESS_UPDATED').map((a: any) => [a.actorId, a.metadata.updatedFields]);
      // Sin depender del orden: dos eventos pueden caer en el mismo milisegundo.
      expect(fields).toHaveLength(3);
      expect(fields).toEqual(expect.arrayContaining([[s.owner.sub, ['internalNotes']], [s.leaving.sub, ['title']], [s.owner.sub, ['frequency']]]));

      // La auditoría guardada sigue completa.
      expect(await prisma.auditLog.count({ where: { workspaceId: s.ws, actorId: s.leaving.sub, metadata: { path: ['updatedFields'], array_contains: ['internalNotes'] } } })).toBe(2);
    });

    it('la exportación administrativa trata igual las notas de tareas y consentimientos', async () => {
      const s = await twoActive();
      await setPassword(s.owner.sub);
      const { id: taskId } = await prisma.therapeuticTask.create({ data: { patientId: s.patientId, title: encryptField('Tarea ficticia')!, status: 'PENDING' } });
      const consent = await prisma.consentRecord.create({ data: { workspaceId: s.ws, patientId: s.patientId, createdById: s.leaving.sub, type: 'DATA_PROCESSING', title: 'Consentimiento ficticio', status: 'PENDING' } });
      const service = () => new PatientTasksService(prisma as any, new PatientAccessService(prisma as any));
      const records = () => new PatientRecordsService(prisma as any, new PatientAccessService(prisma as any));
      // El DTO tal como llega por HTTP: con todos sus campos declarados.
      const pipe = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true });
      const task = async (body: object) => service().updateTherapeuticTask(s.ws, s.leaving, s.patientId, taskId, await pipe.transform(body, { type: 'body', metatype: UpdateTherapeuticTaskDto }));
      const logs = async () => (await new ExportsService(prisma as any).exportWorkspace(s.owner, PASSWORD)).recentAuditLogs.filter((a: any) => /_UPDATED$/.test(a.action)) as any[];

      await task({ clinicianNotes: 'Nota ficticia' });
      await service().updateTherapeuticTask(s.ws, s.leaving, s.patientId, taskId, { clinicianNotes: 'Nota ficticia' } as any);
      await records().updateConsentRecord(s.ws, s.leaving, s.patientId, consent.id, { notes: 'Nota ficticia' } as any);
      expect(await prisma.auditLog.count({ where: { workspaceId: s.ws, action: { endsWith: '_UPDATED' } } })).toBe(3);
      expect(await logs()).toEqual([]);

      await task({ status: 'IN_PROGRESS', clinicianNotes: 'Nota ficticia' });
      await service().updateTherapeuticTask(s.ws, s.leaving, s.patientId, taskId, { title: 'Otra tarea ficticia' } as any);
      await records().updateConsentRecord(s.ws, s.leaving, s.patientId, consent.id, { title: 'Otro ficticio', notes: 'Nota ficticia' } as any);
      const seen = await logs();
      expect(seen).toHaveLength(3);
      const event = (action: string, metadata: object) => expect.objectContaining({ action, metadata: expect.objectContaining(metadata) });
      expect(seen).toEqual(expect.arrayContaining([
        event('CONSENT_RECORD_UPDATED', { updatedFields: ['title'] }),
        event('THERAPEUTIC_TASK_UPDATED', { from: 'IN_PROGRESS', to: 'IN_PROGRESS', updatedFields: ['title'] }),
        event('THERAPEUTIC_TASK_UPDATED', { from: 'PENDING', to: 'IN_PROGRESS' }),
      ]));
      expect(JSON.stringify(seen)).not.toMatch(/clinicianNotes|"notes"/);
    });

    it('la exportación del paciente solo lleva updatedAt en los procesos y citas de quien exporta', async () => {
      const s = await twoActive();
      const own = await s.session(inDays(2));
      const other = await s.session(inDays(3), { therapistId: s.target.sub, clinicalProcessId: s.recentId });
      for (const [actor, processId, sessionId] of [[s.leaving, s.processId, own.id], [s.target, s.recentId, other.id]] as const) {
        await setPassword(actor.sub);
        const { patient } = (await new ExportsService(prisma as any).exportPatient(actor, s.patientId, PASSWORD)) as any;
        expect(patient.clinicalProcesses).toHaveLength(2);
        expect(patient.sessions).toHaveLength(2);
        const dated = (rows: any[]) => rows.filter((row) => 'updatedAt' in row).map((row) => row.id);
        expect(dated(patient.clinicalProcesses)).toEqual([processId]);
        expect(dated(patient.sessions)).toEqual([sessionId]);
      }
    });

    it('portal: los profesionales reservables salen en el mismo orden tras guardar una nota interna', async () => {
      const s = await twoActive();
      await prisma.therapistAvailability.createMany({ data: [s.leaving, s.target].map((t) => ({ workspaceId: s.ws, therapistId: t.sub, portalBookingEnabled: true })) });
      const portal = { portalAccountId: 'cuenta-ficticia', patientId: s.patientId, workspaceId: s.ws, accessorType: 'PATIENT' } as any;
      const options = () => new PortalBookingService(prisma as any).options(portal);
      const before = await options();
      expect(before.therapists.map((t) => t.id)).toEqual([s.target.sub, s.leaving.sub]);
      await processes().update(s.ws, s.leaving, s.processId, { internalNotes: SUMMARY } as any);
      expect(await options()).toEqual(before);
    });
  });
});
