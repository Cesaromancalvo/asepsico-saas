import { INestApplication, ValidationPipe } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import * as cookieParser from 'cookie-parser';
import request = require('supertest');
import { hash } from 'bcryptjs';
import { getJwtSecret } from '../src/auth/jwt-secret.util';
import { getCurrentLegalDocuments } from '../src/legal/legal-documents';
import { SampleDataGuideService } from '../src/sample-data/sample-data-guide.service';
import { ClinicalProcessesService } from '../src/clinical-processes/clinical-processes.service';
import { NotificationsService } from '../src/notifications/notifications.service';
import { ExportsService } from '../src/exports/exports.service';
import { PortalService } from '../src/portal/portal.service';
import { encryptField } from '../src/common/crypto/field-encryption';
import { PortalBookingService } from '../src/scheduling/portal-booking.service';
import { SessionSeriesService } from '../src/sessions/session-series.service';
import { SessionsService } from '../src/sessions/sessions.service';

/**
 * Citas periódicas contra PostgreSQL REAL. Como los demás *-db: solo con RACE_DATABASE_URL (BD
 * DESECHABLE ya migrada); con RACE_DATABASE_REQUIRED=1 su ausencia hace fallar la suite.
 * Datos 100 % ficticios.
 */
const url = process.env.RACE_DATABASE_URL;
if (process.env.RACE_DATABASE_REQUIRED === '1' && !url) {
  throw new Error('RACE_DATABASE_REQUIRED=1 pero RACE_DATABASE_URL no está definida: el test de citas periódicas no puede omitirse aquí.');
}
const describeDb = url ? describe : describe.skip;
jest.setTimeout(180_000);

const run = `series-${Date.now()}`;
const NOTE = 'NOTA-CLINICA-FICTICIA';
const YEAR = new Date().getUTCFullYear() + 1;
/** Primer martes de marzo de un año futuro: la serie semanal cruza el cambio de hora de marzo. */
const FIRST = (() => { const d = new Date(Date.UTC(YEAR, 2, 1)); d.setUTCDate(1 + ((2 - d.getUTCDay() + 7) % 7)); return d; })();
/** Instante de las hh:mm de Madrid, `days` días después del primer martes. */
const madrid = (days: number, hour = 10, minute = 0) => {
  const day = new Date(FIRST.getTime() + days * 86_400_000);
  const utc = Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), hour, minute);
  const local = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Madrid', hour: '2-digit', hourCycle: 'h23' }).format(new Date(utc)));
  return new Date(utc - ((local - hour + 24) % 24) * 3_600_000);
};
const plus = (d: Date, minutes = 50) => new Date(d.getTime() + minutes * 60_000);

describeDb('Citas periódicas (PostgreSQL real)', () => {
  let prisma: PrismaClient;
  let ws: string; let otherWs: string; let reception: any; let owner: any;
  let n = 0;
  const series = () => new SessionSeriesService(prisma as any);
  const sessions = () => new SessionsService(prisma as any);
  const user = async (role: string, workspaceId = ws) => {
    const u = await prisma.user.create({ data: { email: `u${++n}-${run}@example.test`, passwordHash: 'hash-ficticio', firstName: role, lastName: 'Ficticio' } });
    await prisma.workspaceMember.create({ data: { workspaceId, userId: u.id, role: role as any, isClinician: role === 'THERAPIST' } });
    return { sub: u.id, workspaceId, role, email: u.email } as any;
  };
  /** Profesional, paciente y proceso propios: cada prueba tiene su agenda. */
  async function scenario() {
    const therapist = await user('THERAPIST');
    const patient = await prisma.patient.create({ data: { workspaceId: ws, firstName: 'Paciente', lastName: `Ficticio ${++n}` } });
    const process = await prisma.clinicalProcess.create({ data: { workspaceId: ws, patientId: patient.id, therapistId: therapist.sub, title: 'Proceso ficticio' } });
    const dto = (over: any = {}) => ({ patientId: patient.id, therapistId: therapist.sub, startsAt: madrid(0).toISOString(), endsAt: plus(madrid(0)).toISOString(), recurrence: { frequency: 'WEEKLY', count: 6 }, ...over }) as any;
    return { therapist, patientId: patient.id, processId: process.id, dto };
  }
  const busy = (s: any, startsAt: Date, data: any = {}) => prisma.session.create({ data: { workspaceId: ws, patientId: s.patientId, therapistId: s.therapist.sub, clinicalProcessId: s.processId, startsAt, endsAt: plus(startsAt), ...data } });
  const rows = (seriesId: string) => prisma.session.findMany({ where: { workspaceId: ws, seriesId }, orderBy: { startsAt: 'asc' } });
  const starts = async (seriesId: string) => (await rows(seriesId)).map((r) => r.startsAt.toISOString());
  const notices = (patientId: string) => prisma.notification.findMany({ where: { workspaceId: ws, patientId, audience: 'PATIENT' }, orderBy: { createdAt: 'asc' } });
  const audits = (seriesId: string, action: string) => prisma.auditLog.findMany({ where: { workspaceId: ws, entityId: seriesId, action } });
  const codeOf = (p: Promise<unknown>) => p.then(() => 'OK', (e: any) => e.getResponse?.().code ?? e.message);
  const weekly = (from: number, to: number, hour = 10) => Array.from({ length: to - from }, (_, i) => madrid((from + i) * 7, hour).toISOString());

  beforeAll(async () => {
    prisma = new PrismaClient({ datasourceUrl: url });
    ws = (await prisma.workspace.create({ data: { name: `Consulta ficticia ${run}` } })).id;
    otherWs = (await prisma.workspace.create({ data: { name: `Otra consulta ficticia ${run}` } })).id;
    reception = await user('ASSISTANT');
    owner = await user('OWNER');
  });
  afterAll(async () => { await prisma?.$disconnect(); });

  it('recepción crea la serie: hora local estable en marzo, choques fuera y una sola auditoría', async () => {
    const s = await scenario();
    const foreign = await scenario();
    await busy(s, plus(madrid(7), 20), { notes: NOTE });
    await busy(s, madrid(14), { status: 'CANCELLED' });
    await busy(foreign, madrid(21));
    const preview = await series().preview(ws, reception, s.dto());
    expect(preview).toMatchObject({ timeZone: 'Europe/Madrid', total: 6, available: 5 });
    expect(preview.dates.map((d) => d.conflict)).toEqual([null, 'SESSION_OVERLAP', null, null, null, null]);
    expect(await prisma.session.count({ where: { workspaceId: ws, patientId: s.patientId, seriesId: { not: null } } })).toBe(0);

    const result = await series().create(ws, reception, s.dto());
    expect(result.created.map((c) => c.startsAt.toISOString())).toEqual([0, 2, 3, 4, 5].map((i) => madrid(i * 7).toISOString()));
    expect(new Set(result.created.map((c) => c.startsAt.getUTCHours()))).toEqual(new Set([9, 8]));
    expect(result.skipped).toEqual([expect.objectContaining({ conflict: 'SESSION_OVERLAP', startsAt: madrid(7) })]);
    expect(JSON.stringify([preview, result])).not.toMatch(new RegExp(`${NOTE}|Ficticio|${s.processId}|${s.patientId}`));

    const [audit, ...more] = await audits(result.seriesId, 'SESSION_SERIES_CREATED');
    expect(more).toHaveLength(0);
    expect(audit).toMatchObject({ actorId: reception.sub, metadata: { requested: 6, created: 5, skipped: 1 } });
    expect(await prisma.auditLog.count({ where: { workspaceId: ws, action: 'SESSION_CREATED', actorId: reception.sub } })).toBe(0);
    const listed = await sessions().list(ws, reception, { patientId: s.patientId } as any);
    expect(listed.data.filter((d: any) => d.seriesId === result.seriesId)).toHaveLength(5);
    expect(JSON.stringify(listed)).not.toMatch(/clinicalProcessId|NOTA-CLINICA|seriesSlotAt/);
  });

  it('octubre, quincenal y hasta fecha; una solicitud del portal pendiente también choca', async () => {
    const s = await scenario();
    const day = Math.round((Date.UTC(YEAR, 9, 1) - FIRST.getTime()) / 86_400_000 / 7) * 7;
    const account = await prisma.patientPortalAccount.create({ data: { workspaceId: ws, patientId: s.patientId, accessorType: 'PATIENT', email: `o${n}-${run}@example.test`, passwordHash: 'hash-ficticio' } });
    const held = madrid(day + 14);
    await prisma.appointmentRequest.create({ data: { workspaceId: ws, patientId: s.patientId, therapistId: s.therapist.sub, clinicalProcessId: s.processId, type: 'NEW', status: 'PENDING', startsAt: held, endsAt: plus(held), heldStartsAt: held, requestedByAccountId: account.id, accessorType: 'PATIENT', expiresAt: held } });
    const until = new Date(FIRST.getTime() + (day + 56) * 86_400_000).toISOString().slice(0, 10);
    const result = await series().create(ws, s.therapist, s.dto({ startsAt: madrid(day).toISOString(), endsAt: plus(madrid(day)).toISOString(), recurrence: { frequency: 'BIWEEKLY', until } }));
    expect(result.requested).toBe(5);
    expect(result.skipped.map((d) => d.conflict)).toEqual(['SLOT_NOT_AVAILABLE']);
    const hours = result.created.map((c) => c.startsAt.getUTCHours());
    expect([hours[0], hours[hours.length - 1]]).toEqual([8, 9]);
    for (const c of result.created) expect(new Intl.DateTimeFormat('es-ES', { timeZone: 'Europe/Madrid', hour: '2-digit', minute: '2-digit' }).format(c.startsAt)).toBe('10:00');
  });

  it('todas las fechas chocan: 409 y no queda nada, ni auditoría', async () => {
    const s = await scenario();
    await series().create(ws, s.therapist, s.dto());
    expect(await codeOf(series().create(ws, s.therapist, s.dto()))).toBe('NO_DATES_AVAILABLE');
    expect(await prisma.session.count({ where: { workspaceId: ws, therapistId: s.therapist.sub } })).toBe(6);
  });

  it('dos altas a la vez sobre la misma agenda: nunca dos citas solapadas', async () => {
    for (let i = 0; i < 5; i += 1) {
      const s = await scenario();
      const results = await Promise.allSettled([
        series().create(ws, reception, s.dto()), series().create(ws, s.therapist, s.dto()),
        sessions().create(ws, reception, { patientId: s.patientId, therapistId: s.therapist.sub, startsAt: plus(madrid(14), 10).toISOString(), endsAt: plus(madrid(14), 60).toISOString() } as any),
      ]);
      for (const r of results) if (r.status === 'rejected') expect([400, 409]).toContain((r.reason as any).getStatus?.());
      const all = await prisma.session.findMany({ where: { workspaceId: ws, therapistId: s.therapist.sub }, orderBy: { startsAt: 'asc' } });
      expect(all).toHaveLength(6);
      all.slice(1).forEach((row, k) => expect(row.startsAt >= all[k].endsAt).toBe(true));
    }
  });

  it('mismas reglas que una cita suelta: proceso, archivado, profesional, espacio y pasado', async () => {
    const s = await scenario();
    const intruder = await user('OWNER', otherWs);
    const colleague = await user('THERAPIST');
    await expect(series().create(otherWs, intruder, s.dto())).rejects.toMatchObject({ status: 400 });
    await expect(series().preview(otherWs, intruder, s.dto())).rejects.toMatchObject({ status: 400 });
    await expect(series().create(ws, colleague, s.dto())).rejects.toMatchObject({ status: 403 });
    await expect(series().create(ws, { ...reception, role: 'PATIENT' }, s.dto())).rejects.toMatchObject({ status: 403 });
    expect(await codeOf(series().create(ws, reception, s.dto({ startsAt: '2020-01-07T09:00:00Z', endsAt: '2020-01-07T10:00:00Z' })))).toBe('START_IN_PAST');
    const { seriesId, created } = await series().create(ws, reception, s.dto());
    for (const status of ['PAUSED', 'CLOSED'] as const) {
      await prisma.clinicalProcess.updateMany({ where: { id: s.processId, workspaceId: ws }, data: { status } });
      await expect(series().create(ws, reception, s.dto())).rejects.toMatchObject({ status: 400 });
      expect(await codeOf(series().reschedule(ws, reception, created[0].id, { startsAt: madrid(1).toISOString(), endsAt: plus(madrid(1)).toISOString() }))).toBe('PROCESS_NOT_ACTIVE');
    }
    expect(await starts(seriesId)).toEqual(weekly(0, 6));
    await prisma.clinicalProcess.updateMany({ where: { id: s.processId, workspaceId: ws }, data: { status: 'ACTIVE' } });
    for (const call of [() => series().cancel(otherWs, intruder, created[0].id), () => series().scope(otherWs, intruder, created[0].id), () => series().reschedule(otherWs, intruder, created[0].id, { startsAt: madrid(1).toISOString(), endsAt: plus(madrid(1)).toISOString() })]) expect(await codeOf(call())).toBe('SESSION_NOT_FOUND');
    for (const call of [() => series().cancel(ws, colleague, created[0].id), () => series().scope(ws, colleague, created[0].id)]) expect(await codeOf(call())).toBe('NOT_OWN_SESSION');
    expect(await prisma.auditLog.count({ where: { workspaceId: ws, actorId: colleague.sub, action: 'CLINICAL_ACCESS_DENIED' } })).toBe(2);
    await prisma.patient.updateMany({ where: { id: s.patientId, workspaceId: ws }, data: { status: 'ARCHIVED' } });
    await expect(series().create(ws, reception, s.dto())).rejects.toMatchObject({ status: 400 });
    const loose = await busy(await scenario(), madrid(0));
    expect(await codeOf(series().cancel(ws, reception, loose.id))).toBe('NOT_IN_SERIES');
  });

  it('cancelar esta y las siguientes: respeta pasadas, realizadas y canceladas; un solo aviso a cada uno', async () => {
    const s = await scenario();
    const { seriesId, created } = await series().create(ws, reception, s.dto({ recurrence: { frequency: 'WEEKLY', count: 8 } }));
    const id = (i: number) => created[i].id;
    await prisma.session.update({ where: { id: id(0) }, data: { startsAt: new Date(Date.now() - 86_400_000), endsAt: new Date(Date.now() - 82_800_000) } });
    await prisma.session.update({ where: { id: id(3) }, data: { status: 'COMPLETED' } });
    await prisma.session.update({ where: { id: id(4) }, data: { status: 'CANCELLED' } });
    expect(await codeOf(series().cancel(ws, reception, id(0)))).toBe('SESSION_ALREADY_STARTED');
    expect(await codeOf(series().cancel(ws, reception, id(3)))).toBe('SESSION_NOT_SCHEDULED');

    const scope = await series().scope(ws, reception, id(2));
    expect(scope).toMatchObject({ changeable: true, cancel: { count: 4, lastStartsAt: created[7].startsAt } });
    const result = await series().cancel(ws, reception, id(2));
    expect(result.cancelled.map((c) => c.id)).toEqual([id(2), id(5), id(6), id(7)]);
    expect(Object.keys(result).sort()).toEqual(['cancelled', 'seriesId']);
    const status = Object.fromEntries((await rows(seriesId)).map((r) => [r.id, r.status]));
    expect(created.map((c) => status[c.id])).toEqual(['SCHEDULED', 'SCHEDULED', 'CANCELLED', 'COMPLETED', 'CANCELLED', 'CANCELLED', 'CANCELLED', 'CANCELLED']);

    const patientNotices = await notices(s.patientId);
    expect(patientNotices.map((x) => [x.title, x.body])).toEqual([['Citas canceladas', 'Se han cancelado algunas de tus próximas citas. Las demás siguen en «Próximas citas». Contacta con tu consulta si tienes dudas.']]);
    expect(await prisma.notificationDelivery.count({ where: { notificationId: { in: patientNotices.map((x) => x.id) } } })).toBe(0);
    const staff = await new NotificationsService(prisma as any).listProfessional(s.therapist);
    expect(staff).toHaveLength(1);
    expect((staff[0] as any).body).toContain('y otras 3 de la serie');
    expect(await audits(seriesId, 'SESSION_SERIES_CANCELLED')).toEqual([expect.objectContaining({ metadata: expect.objectContaining({ cancelled: 4, sessionIds: [id(2), id(5), id(6), id(7)] }) })]);
  });

  it('cancelar la serie con peticiones de cancelación pendientes en dos de sus citas: quedan aprobadas y hay un solo aviso', async () => {
    const s = await scenario();
    const { created } = await series().create(ws, reception, s.dto());
    const account = await prisma.patientPortalAccount.create({ data: { workspaceId: ws, patientId: s.patientId, accessorType: 'PATIENT', email: `c${n}-${run}@example.test`, passwordHash: 'hash-ficticio' } });
    await prisma.therapistAvailability.create({ data: { workspaceId: ws, therapistId: s.therapist.sub, portalBookingEnabled: true } });
    const portal = { portalAccountId: account.id, patientId: s.patientId, workspaceId: ws, accessorType: 'PATIENT' } as any;
    // La de la primera cita, anterior a la elegida, no se toca.
    for (const i of [0, 2, 4]) await new PortalBookingService(prisma as any).cancelRequest(portal, { sessionId: created[i].id });

    expect((await series().cancel(ws, reception, created[1].id)).cancelled).toHaveLength(5);
    const requests = await prisma.appointmentRequest.findMany({ where: { workspaceId: ws, patientId: s.patientId }, select: { sessionId: true, status: true } });
    expect(new Map(requests.map((r) => [r.sessionId, r.status]))).toEqual(new Map([[created[0].id, 'PENDING'], [created[2].id, 'APPROVED'], [created[4].id, 'APPROVED']]));
    expect((await notices(s.patientId)).map((x) => x.title)).toEqual(['Citas canceladas']);
  });

  it('mover esta y las siguientes: hora local estable, anteriores intactas, un aviso y las peticiones del portal cerradas', async () => {
    const s = await scenario();
    const { seriesId, created } = await series().create(ws, reception, s.dto());
    const account = await prisma.patientPortalAccount.create({ data: { workspaceId: ws, patientId: s.patientId, accessorType: 'PATIENT', email: `m${n}-${run}@example.test`, passwordHash: 'hash-ficticio' } });
    await prisma.therapistAvailability.create({ data: { workspaceId: ws, therapistId: s.therapist.sub, portalBookingEnabled: true } });
    await new PortalBookingService(prisma as any).cancelRequest({ portalAccountId: account.id, patientId: s.patientId, workspaceId: ws, accessorType: 'PATIENT' } as any, { sessionId: created[4].id });
    const result = await series().reschedule(ws, reception, created[2].id, { startsAt: madrid(15, 17).toISOString(), endsAt: plus(madrid(15, 17), 60).toISOString() });
    expect(result.notMoved).toEqual([]);
    expect(await starts(seriesId)).toEqual([...weekly(0, 2), ...[2, 3, 4, 5].map((i) => madrid(i * 7 + 1, 17).toISOString())]);
    expect((await rows(seriesId)).slice(2).every((r) => r.endsAt.getTime() - r.startsAt.getTime() === 3_600_000)).toBe(true);
    const list = await notices(s.patientId);
    expect(list.map((x) => x.title)).toEqual(['Tus citas han cambiado']);
    expect(list[0].body).toMatch(/^Se han movido 4 de tus próximas citas\. La primera pasa al miércoles .*, 17:00\. .*ya no es válida/);
    expect(await prisma.appointmentRequest.count({ where: { workspaceId: ws, patientId: s.patientId, status: 'REJECTED' } })).toBe(1);
    expect(await audits(seriesId, 'SESSION_SERIES_RESCHEDULED')).toHaveLength(1);
    // Cada cita movida se encuentra también por su propio id; las que no se tocan, no tienen entrada.
    const own = await prisma.auditLog.findMany({ where: { workspaceId: ws, entityType: 'Session', entityId: { in: created.map((c) => c.id) } } });
    expect(own).toHaveLength(4);
    expect(own.find((a) => a.entityId === created[3].id)).toMatchObject({
      action: 'SESSION_RESCHEDULED_IN_SERIES', actorId: reception.sub,
      metadata: { seriesId, from: { startsAt: madrid(21).toISOString() }, to: { startsAt: madrid(22, 17).toISOString() } },
    });
    await series().cancel(ws, reception, created[5].id);
    expect(await prisma.auditLog.findMany({ where: { workspaceId: ws, entityId: created[5].id, action: 'SESSION_CANCELLED_IN_SERIES' } })).toEqual([expect.objectContaining({ entityType: 'Session', metadata: expect.objectContaining({ seriesId, to: 'CANCELLED' }) })]);
  });

  it('mover con choques: 409 sin tocar nada; con skipConflicts se mueven las demás y otra vez en bloque no las descoloca', async () => {
    const s = await scenario();
    const { seriesId, created } = await series().create(ws, reception, s.dto());
    await busy(s, madrid(22, 12));
    const to = (days: number, hour: number) => ({ startsAt: madrid(days, hour).toISOString(), endsAt: plus(madrid(days, hour)).toISOString() });
    const error: any = await series().reschedule(ws, reception, created[1].id, to(8, 12)).catch((e) => e.getResponse());
    expect(error).toMatchObject({ code: 'SERIES_CONFLICTS', movable: 4, conflicts: [{ sessionId: created[3].id, target: { conflict: 'SESSION_OVERLAP' } }] });
    expect(await starts(seriesId)).toEqual(weekly(0, 6));
    expect(await notices(s.patientId)).toHaveLength(0);

    const keptBefore = await prisma.session.findUniqueOrThrow({ where: { id: created[3].id } });
    const moved = await series().reschedule(ws, reception, created[1].id, { ...to(8, 12), skipConflicts: true });
    const keptAfter = await prisma.session.findUniqueOrThrow({ where: { id: created[3].id } });
    expect(keptAfter).toEqual({ ...keptBefore, seriesSlotAt: madrid(22, 12) });
    expect(await audits(seriesId, 'SESSION_SERIES_RESCHEDULED')).toEqual([expect.objectContaining({ metadata: expect.objectContaining({ moved: 4, slotOnlySessionIds: [created[3].id] }) })]);
    expect(moved.notMoved.map((x) => [x.id, x.reason])).toEqual([[created[3].id, 'SESSION_OVERLAP']]);
    expect(await starts(seriesId)).toEqual([madrid(0), madrid(8, 12), madrid(15, 12), madrid(21), madrid(29, 12), madrid(36, 12)].map((d) => d.toISOString()));
    const again = await series().reschedule(ws, reception, created[1].id, to(9, 12));
    expect(again.notMoved.map((x) => [x.id, x.reason])).toEqual([[created[3].id, 'MOVED_SEPARATELY']]);
    expect(await starts(seriesId)).toEqual([madrid(0), madrid(9, 12), madrid(16, 12), madrid(21), madrid(30, 12), madrid(37, 12)].map((d) => d.toISOString()));

    await busy(s, madrid(10, 18));
    expect(await codeOf(series().reschedule(ws, reception, created[1].id, { ...to(10, 18), skipConflicts: true }))).toBe('SESSION_OVERLAP');
    expect(await codeOf(series().reschedule(ws, reception, created[1].id, to(9, 12)))).toBe('NO_CHANGE');
  });

  it('«solo esta» no arrastra a las demás; la movida por separado conserva su hora al mover, y sí se cancela', async () => {
    const s = await scenario();
    const { seriesId, created } = await series().create(ws, reception, s.dto());
    await sessions().reschedule(ws, reception, created[3].id, { startsAt: madrid(23, 16).toISOString(), endsAt: plus(madrid(23, 16)).toISOString() } as any);
    expect(await starts(seriesId)).toEqual([...weekly(0, 3), madrid(23, 16).toISOString(), ...weekly(4, 6)]);
    const moved = await series().reschedule(ws, s.therapist, created[1].id, { startsAt: madrid(7, 11).toISOString(), endsAt: plus(madrid(7, 11)).toISOString() });
    expect(moved.notMoved.map((x) => x.reason)).toEqual(['MOVED_SEPARATELY']);
    // Y desde la movida por separado, las siguientes la acompañan a su nuevo día.
    await series().reschedule(ws, s.therapist, created[3].id, { startsAt: madrid(24, 16).toISOString(), endsAt: plus(madrid(24, 16)).toISOString() });
    expect((await starts(seriesId)).slice(3)).toEqual([24, 31, 38].map((d) => madrid(d, 16).toISOString()));
    await sessions().close(ws, reception, created[4].id, 'CANCELLED' as any);
    expect((await series().cancel(ws, reception, created[2].id)).cancelled.map((c) => c.id)).toEqual([created[2].id, created[3].id, created[5].id]);
  });

  it('si el aviso falla se deshace todo; si una cita cambia de estado a la vez, no se aplica nada', async () => {
    const s = await scenario();
    const { seriesId, created } = await series().create(ws, reception, s.dto());
    const failing: any = new Proxy(prisma, { get: (t: any, k) => (k !== '$transaction' ? t[k] : (cb: any, o: any) => t.$transaction((tx: any) => cb(new Proxy(tx, { get: (i: any, j) => (j === 'notification' ? { create: async () => { throw new Error('fallo simulado'); } } : i[j]) })), o)) });
    await expect(new SessionSeriesService(failing).cancel(ws, reception, created[0].id)).rejects.toThrow('fallo simulado');
    await expect(new SessionSeriesService(failing).reschedule(ws, reception, created[0].id, { startsAt: madrid(1).toISOString(), endsAt: plus(madrid(1)).toISOString() })).rejects.toThrow('fallo simulado');
    expect(await starts(seriesId)).toEqual(weekly(0, 6));
    expect((await rows(seriesId)).every((r) => r.status === 'SCHEDULED')).toBe(true);
    expect(await prisma.auditLog.count({ where: { workspaceId: ws, entityId: seriesId } })).toBe(1);

    // Otra persona la marca como realizada justo entre la lectura y la cancelación.
    const racing: any = new Proxy(prisma, { get: (t: any, k) => (k !== '$transaction' ? t[k] : (cb: any, o: any) => t.$transaction((tx: any) => cb(new Proxy(tx, { get: (i: any, j) => (j !== 'session' ? i[j] : new Proxy(i.session, { get: (m: any, f) => (f !== 'updateMany' ? m[f].bind(m) : async (args: any) => { await prisma.session.update({ where: { id: created[2].id }, data: { status: 'COMPLETED' } }); return m.updateMany(args); }) })) })), o)) });
    expect(await codeOf(new SessionSeriesService(racing).cancel(ws, reception, created[1].id))).toBe('SERIES_CHANGED');
    expect((await rows(seriesId)).map((r) => r.status)).toEqual(['SCHEDULED', 'SCHEDULED', 'COMPLETED', 'SCHEDULED', 'SCHEDULED', 'SCHEDULED']);
  });

  it('cancelar la serie y cerrar el proceso, o mover y cancelar, a la vez: sin interbloqueos y un aviso', async () => {
    for (let i = 0; i < 6; i += 1) {
      const s = await scenario();
      const { seriesId, created } = await series().create(ws, reception, s.dto());
      const results = await Promise.allSettled([
        series().cancel(ws, reception, created[0].id),
        i % 2 ? new ClinicalProcessesService(prisma as any).changeStatus(ws, s.therapist, s.processId, 'CLOSED', { cancelFutureSessions: true }) : series().cancel(ws, s.therapist, created[0].id),
      ]);
      for (const r of results) if (r.status === 'rejected') expect([400, 409]).toContain((r.reason as any).getStatus?.());
      expect((await rows(seriesId)).every((r) => r.status === 'CANCELLED')).toBe(true);
      expect(await notices(s.patientId)).toHaveLength(1);
    }
  });

  it('cada cita de la serie genera su propio recordatorio, con las preferencias de siempre', async () => {
    const s = await scenario();
    const start = new Date(Math.ceil(Date.now() / 3_600_000) * 3_600_000 + 2 * 3_600_000);
    const { created } = await series().create(ws, reception, s.dto({ startsAt: start.toISOString(), endsAt: plus(start).toISOString(), recurrence: { frequency: 'WEEKLY', count: 3 } }));
    const reminders = () => prisma.notification.count({ where: { workspaceId: ws, patientId: s.patientId, type: 'APPOINTMENT_REMINDER' } });
    await new NotificationsService(prisma as any).processDue(owner);
    expect(await reminders()).toBe(1);
    // Llega la semana siguiente: la segunda cita entra en la ventana y tiene el suyo.
    await prisma.session.update({ where: { id: created[1].id }, data: { startsAt: plus(start, 120), endsAt: plus(start, 170) } });
    await new NotificationsService(prisma as any).processDue(owner);
    await new NotificationsService(prisma as any).processDue(owner);
    expect(await reminders()).toBe(2);
    expect(await prisma.notificationDelivery.count({ where: { notification: { patientId: s.patientId } } })).toBe(0);
  });

  it('una cita con nota se trata igual: misma respuesta para recepción y OWNER no clínica, y la nota no cambia', async () => {
    for (const actor of [reception, owner]) {
      const outcome = async (withNote: boolean) => {
        const s = await scenario();
        const { created } = await series().create(ws, actor, s.dto());
        const cipher = { notes: encryptField(NOTE)!, internalSummary: encryptField(`${NOTE}-interna`)! };
        const noted = [created[1].id, created[3].id];
        if (withNote) await prisma.session.updateMany({ where: { id: { in: noted } }, data: cipher });
        const label = new Map(created.map((c, i) => [c.id, `cita-${i}`]));
        const scope = await series().scope(ws, actor, created[1].id);
        const moved = await series().reschedule(ws, actor, created[1].id, { startsAt: madrid(8, 12).toISOString(), endsAt: plus(madrid(8, 12)).toISOString() });
        const cancelled = await series().cancel(ws, actor, created[1].id);
        if (withNote) for (const row of await prisma.session.findMany({ where: { id: { in: noted } } })) expect(row).toMatchObject({ ...cipher, status: 'CANCELLED' });
        return JSON.parse(JSON.stringify([scope, moved, cancelled], (k, v) => (k === 'seriesId' ? 'serie' : k === 'id' ? label.get(v) : v)));
      };
      const plain = await outcome(false);
      expect(await outcome(true)).toEqual(plain);
      expect(plain[2].cancelled).toHaveLength(5);
    }
  });

  it('serie repartida entre dos profesionales: solo se tocan las citas del profesional de la elegida', async () => {
    const s = await scenario();
    const colleague = await user('THERAPIST');
    const { seriesId, created } = await series().create(ws, reception, s.dto());
    const others = [created[3].id, created[5].id];
    await prisma.session.updateMany({ where: { workspaceId: ws, id: { in: others } }, data: { therapistId: colleague.sub } });
    const before = await prisma.session.findMany({ where: { id: { in: others } }, orderBy: { id: 'asc' } });
    const moved = await series().reschedule(ws, reception, created[1].id, { startsAt: madrid(8, 12).toISOString(), endsAt: plus(madrid(8, 12)).toISOString() });
    expect(moved.moved.map((m) => m.id)).toEqual([created[1].id, created[2].id, created[4].id]);
    expect(JSON.stringify(moved)).not.toMatch(new RegExp(others.join('|')));
    expect(await codeOf(series().cancel(ws, s.therapist, others[0]))).toBe('NOT_OWN_SESSION');
    expect((await series().cancel(ws, s.therapist, created[1].id)).cancelled).toHaveLength(3);
    expect(await prisma.session.findMany({ where: { id: { in: others } }, orderBy: { id: 'asc' } })).toEqual(before);
    expect((await series().cancel(ws, colleague, others[0])).cancelled.map((c) => c.id)).toEqual(others);
    expect((await rows(seriesId)).filter((r) => r.status === 'SCHEDULED').map((r) => r.id)).toEqual([created[0].id]);
  });

  it('el portal enseña las 26 citas de la serie, en orden, en «Próximas citas» y en las que se pueden cambiar', async () => {
    const s = await scenario();
    const { created } = await series().create(ws, reception, s.dto({ recurrence: { frequency: 'WEEKLY', count: 26 } }));
    expect(created).toHaveLength(26);
    const account = await prisma.patientPortalAccount.create({ data: { workspaceId: ws, patientId: s.patientId, accessorType: 'PATIENT', email: `v${n}-${run}@example.test`, passwordHash: 'hash-ficticio', mustChangePassword: false } });
    const portal = { portalAccountId: account.id, patientId: s.patientId, workspaceId: ws, accessorType: 'PATIENT' } as any;
    const ids = created.map((c) => c.id);
    const dashboard = await new PortalService(prisma as any, {} as any).dashboard(portal);
    expect(dashboard.sessions.map((x: any) => x.id)).toEqual(ids);
    expect((await new PortalBookingService(prisma as any).options(portal)).appointments.map((a) => a.id)).toEqual(ids);
    expect(JSON.stringify(dashboard.sessions)).not.toMatch(/series/);
  });

  it('la hora de pauta no sale en el detalle de la cita, ni en el del proceso, ni en la exportación clínica', async () => {
    const s = await scenario();
    await prisma.user.update({ where: { id: s.therapist.sub }, data: { passwordHash: await hash('ClaveFicticia-123456', 4) } });
    const { created, seriesId } = await series().create(ws, s.therapist, s.dto());
    const views = [
      await sessions().get(ws, s.therapist, created[0].id), await sessions().get(ws, owner, created[0].id), await sessions().get(ws, reception, created[0].id),
      await new ClinicalProcessesService(prisma as any).get(ws, s.therapist, s.processId),
      await new ExportsService(prisma as any).exportPatient(s.therapist, s.patientId, 'ClaveFicticia-123456'),
    ];
    for (const view of views) {
      expect(JSON.stringify(view)).toContain(seriesId);
      expect(JSON.stringify(view)).not.toContain('seriesSlotAt');
    }
  });

  it('como mucho a dos años vista, al crear y al mover: 400 con texto claro, también en el año 9999', async () => {
    const s = await scenario();
    const { seriesId, created } = await series().create(ws, reception, s.dto());
    const far = new Date(); far.setUTCFullYear(far.getUTCFullYear() + 2); far.setUTCDate(far.getUTCDate() + 1);
    for (const start of [far, new Date('9999-12-28T10:00:00Z')]) {
      const dates = { startsAt: start.toISOString(), endsAt: plus(start).toISOString() };
      expect(await codeOf(series().create(ws, reception, s.dto(dates)))).toBe('START_TOO_FAR');
      expect(await codeOf(series().preview(ws, reception, s.dto(dates)))).toBe('START_TOO_FAR');
      await expect(series().reschedule(ws, reception, created[0].id, dates)).rejects.toMatchObject({ status: 400, message: 'No se puede mover una cita a más de dos años vista' });
    }
    expect(await starts(seriesId)).toEqual(weekly(0, 6));
    const near = new Date(far.getTime() - 3 * 86_400_000);
    expect((await series().preview(ws, reception, s.dto({ startsAt: near.toISOString(), endsAt: plus(near).toISOString() }))).total).toBe(6);
  });

  it('citas de ejemplo desplazadas al día de entrada: la serie creada en la prueba conserva su pauta', async () => {
    const demoWs = (await prisma.workspace.create({ data: { name: `Prueba ficticia ${run}`, sampleDataLoadedAt: new Date(Date.now() - 3 * 86_400_000) } })).id;
    const demoOwner = await user('OWNER', demoWs);
    const patient = await prisma.patient.create({ data: { workspaceId: demoWs, isDemo: true, firstName: 'Ejemplo', lastName: 'Ficticio' } });
    await prisma.clinicalProcess.create({ data: { workspaceId: demoWs, patientId: patient.id, therapistId: demoOwner.sub, title: 'Proceso ficticio' } });
    const { seriesId } = await series().create(demoWs, demoOwner, { patientId: patient.id, startsAt: madrid(0).toISOString(), endsAt: plus(madrid(0)).toISOString(), recurrence: { frequency: 'WEEKLY', count: 5 } } as any);
    const savedDemo = process.env.DEMO_ENVIRONMENT;
    process.env.DEMO_ENVIRONMENT = 'true';
    try {
      expect(await new SampleDataGuideService(prisma as any).redate(demoWs, demoOwner, {} as any)).toMatchObject({ redated: true, sessions: 5 });
    } finally {
      if (savedDemo === undefined) delete process.env.DEMO_ENVIRONMENT; else process.env.DEMO_ENVIRONMENT = savedDemo;
    }
    const after = await prisma.session.findMany({ where: { workspaceId: demoWs, seriesId } });
    expect(after.some((r) => r.startsAt.getTime() === madrid(0).getTime())).toBe(false);
    for (const r of after) expect(r.seriesSlotAt).toEqual(r.startsAt);
  });

  it('por HTTP: rutas, roles, CSRF y validación reales', async () => {
    const savedUrl = process.env.DATABASE_URL;
    process.env.DATABASE_URL = url;
    let app: INestApplication | undefined;
    try {
      const s = await scenario();
      for (const u of [reception, s.therapist]) {
        await prisma.user.update({ where: { id: u.sub }, data: { totpEnabled: true } });
        for (const doc of getCurrentLegalDocuments()) await prisma.termsAcceptance.create({ data: { workspaceId: ws, userId: u.sub, documentType: doc.type, version: doc.version, textHash: doc.textHash } });
      }
      const { AppModule } = await import('../src/app.module');
      app = (await Test.createTestingModule({ imports: [AppModule] }).compile()).createNestApplication({ logger: false }) as INestApplication;
      app.setGlobalPrefix('api/v1');
      app.use(cookieParser());
      app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
      await app.init();
      const jwt = new JwtService({ secret: getJwtSecret(), signOptions: { expiresIn: '15m' } });
      const auth = (u: any) => ({ Authorization: `Bearer ${jwt.sign({ sub: u.sub, email: u.email, workspaceId: ws, role: u.role, mfaEnabled: true, tv: 0 })}` });
      const csrf = { Cookie: 'csrf_token=csrf-ficticio', 'x-csrf-token': 'csrf-ficticio' };
      const http = () => request(app!.getHttpServer());

      await http().post('/api/v1/sessions/series/preview').send(s.dto()).expect(401);
      await http().post('/api/v1/sessions/series').set(auth(reception)).send(s.dto()).expect(403);
      await http().post('/api/v1/sessions/series').set({ ...auth(reception), ...csrf }).send(s.dto({ notes: NOTE })).expect(400);
      const preview = await http().post('/api/v1/sessions/series/preview').set({ ...auth(reception), ...csrf }).send(s.dto()).expect(200);
      expect(Object.keys(preview.body.dates[0]).sort()).toEqual(['conflict', 'date', 'endsAt', 'startsAt']);
      const made = await http().post('/api/v1/sessions/series').set({ ...auth(reception), ...csrf }).send(s.dto()).expect(201);
      expect(Object.keys(made.body).sort()).toEqual(['created', 'requested', 'seriesId', 'skipped', 'timeZone']);
      const id = made.body.created[1].id;
      await http().get(`/api/v1/sessions/${id}/series`).set(auth(s.therapist)).expect(200).expect((r) => expect(r.body.cancel.count).toBe(5));
      const detail = await http().get(`/api/v1/sessions/${id}`).set(auth(reception)).expect(200);
      expect(detail.body.seriesId).toBe(made.body.seriesId);
      expect(detail.body).not.toHaveProperty('seriesSlotAt');
      await http().patch(`/api/v1/sessions/${id}/series/reschedule`).set({ ...auth(s.therapist), ...csrf }).send({ startsAt: madrid(8).toISOString(), endsAt: plus(madrid(8)).toISOString() }).expect(200).expect((r) => expect(r.body.moved).toHaveLength(5));
      const cancel = await http().patch(`/api/v1/sessions/${id}/series/cancel`).set({ ...auth(reception), ...csrf }).expect(200);
      expect(cancel.body.cancelled).toHaveLength(5);
      // Límite por minuto propio de cada ruta: 20 al escribir y 30 en la vista previa.
      expect(cancel.headers['x-ratelimit-limit']).toBe('20');
      expect(made.headers['x-ratelimit-limit']).toBe('20');
      expect(preview.headers['x-ratelimit-limit']).toBe('30');
    } finally {
      await app?.close();
      if (savedUrl === undefined) delete process.env.DATABASE_URL; else process.env.DATABASE_URL = savedUrl;
    }
  });
});
