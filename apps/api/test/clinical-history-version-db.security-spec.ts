import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import * as cookieParser from 'cookie-parser';
import request = require('supertest');
import { ClinicalAccessModule } from '../src/clinical-access/clinical-access.module';
import { JwtAuthGuard } from '../src/common/guards/jwt-auth.guard';
import { DatabaseModule } from '../src/database/database.module';
import { PrismaService } from '../src/database/prisma.service';
import { PatientsModule } from '../src/patients/patients.module';

/**
 * Guardar la historia clínica con control de versión, por HTTP y contra PostgreSQL REAL. Como los demás
 * *-db: solo con RACE_DATABASE_URL (BD DESECHABLE ya migrada); con RACE_DATABASE_REQUIRED=1 su
 * ausencia hace fallar la suite. Datos 100 % ficticios.
 */
const url = process.env.RACE_DATABASE_URL;
if (process.env.RACE_DATABASE_REQUIRED === '1' && !url) {
  throw new Error('RACE_DATABASE_REQUIRED=1 pero RACE_DATABASE_URL no está definida: este test no puede omitirse aquí.');
}
const describeDb = url ? describe : describe.skip;
jest.setTimeout(60_000);
const run = `history-version-${Date.now()}`;
const ROUNDS = 10;

describeDb('Historia clínica: versión al guardar (PostgreSQL real)', () => {
  let prisma: PrismaClient;
  let app: INestApplication;
  let n = 0;
  let ws: string;
  const actors: Record<string, any> = {};
  /** Se ejecuta una vez, justo antes de crear la historia: el hueco entre «no hay» y «la creo». */
  let beforeCreate: (() => Promise<unknown>) | null = null;
  /** Se ejecuta una vez, dentro de la transacción y justo antes de comprobar que el paciente es del espacio. */
  let beforeWrite: (() => Promise<unknown>) | null = null;
  let failAudit = false;

  const member = async (workspaceId: string, role: 'OWNER' | 'THERAPIST' | 'ASSISTANT', isClinician: boolean) => {
    const user = await prisma.user.create({ data: { email: `u${++n}-${run}@example.test`, passwordHash: 'hash-ficticio', firstName: 'Nombre', lastName: 'Ficticio' } });
    await prisma.workspaceMember.create({ data: { workspaceId, userId: user.id, role, isClinician } });
    return { sub: user.id, workspaceId, role, email: user.email };
  };

  beforeAll(async () => {
    prisma = new PrismaClient({ datasourceUrl: url });
    const hooked = prisma.$extends({ query: { clinicalHistory: { async createMany({ args, query }) {
      const before = beforeCreate;
      beforeCreate = null;
      await before?.();
      return query(args);
    } }, patient: { async findFirst({ args, query }) {
      // La comprobación de pertenencia de la transacción: pide solo el id, dentro del espacio.
      const isOwnershipCheck = args.select && Object.keys(args.select).join() === 'id' && Object.keys(args.where ?? {}).sort().join() === 'id,workspaceId';
      if (isOwnershipCheck && beforeWrite) { const before = beforeWrite; beforeWrite = null; await before(); }
      return query(args);
    } }, auditLog: { async create({ args, query }) {
      if (failAudit && args.data.action === 'CLINICAL_HISTORY_UPDATED') throw new Error('fallo ficticio');
      return query(args);
    } } } });
    ws = (await prisma.workspace.create({ data: { name: `Consulta ficticia ${run}` } })).id;
    const elsewhere = (await prisma.workspace.create({ data: { name: `Otra consulta ficticia ${run}` } })).id;
    actors.treating = await member(ws, 'THERAPIST', true);
    actors.colleague = await member(ws, 'THERAPIST', true);
    actors.owner = await member(ws, 'OWNER', false);
    actors.assistant = await member(ws, 'ASSISTANT', false);
    actors.elsewhere = await member(elsewhere, 'THERAPIST', true);
    const moduleRef = await Test.createTestingModule({ imports: [DatabaseModule, ClinicalAccessModule, PatientsModule] })
      .overrideProvider(PrismaService).useValue(hooked)
      .overrideGuard(JwtAuthGuard).useValue({ canActivate: (context: any) => {
        const req = context.switchToHttp().getRequest();
        req.user = actors[req.headers['x-test-actor']];
        return true;
      } })
      .compile();
    app = moduleRef.createNestApplication();
    app.use(cookieParser());
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    await app.listen(0, '127.0.0.1');
  });
  afterAll(async () => { await app?.close(); await prisma?.$disconnect(); });
  afterEach(() => { beforeCreate = null; beforeWrite = null; failAudit = false; });

  const path = (id: string) => `/patients/${id}/history`;
  const load = async (id: string) => (await request(app.getHttpServer()).get(path(id)).set('x-test-actor', 'treating').expect(200)).body;
  const save = (id: string, body: object, actor = 'treating') =>
    request(app.getHttpServer()).patch(path(id)).set('x-test-actor', actor).set('Cookie', 'csrf_token=token-a').set('x-csrf-token', 'token-a').send(body);
  const row = (patientId: string) => prisma.clinicalHistory.findUnique({ where: { patientId } });
  const audits = (patientId: string) => prisma.auditLog.findMany({ where: { workspaceId: ws, action: 'CLINICAL_HISTORY_UPDATED', metadata: { path: ['patientId'], equals: patientId } } });

  async function patient(history?: object) {
    const { id } = await prisma.patient.create({ data: { workspaceId: ws, firstName: 'Paciente', lastName: 'Ficticio' } });
    await prisma.clinicalProcess.create({ data: { workspaceId: ws, patientId: id, therapistId: actors.treating.sub, title: 'Proceso ficticio' } });
    // Con fecha pasada: cada guardado deja otra versión, sin depender del milisegundo.
    if (history) await prisma.clinicalHistory.create({ data: { patientId: id, ...history, updatedAt: new Date(Date.now() - 3_600_000) } });
    return id;
  }
  const expectConflict = (res: request.Response) => {
    expect(res.status).toBe(409);
    expect(res.body).toEqual({ statusCode: 409, code: 'CLINICAL_HISTORY_CHANGED', message: 'La historia ha cambiado desde que la abriste. Vuelve a cargarla y revisa los cambios antes de guardar.' });
  };

  it('con la versión cargada se guarda, y la respuesta sirve para el siguiente guardado', async () => {
    const id = await patient({});
    const first = await save(id, { currentProblem: 'Texto A', expectedUpdatedAt: (await load(id)).updatedAt }).expect(200);
    expect(first.body).toMatchObject({ currentProblem: 'Texto A' });
    await save(id, { riskFactors: 'Texto B', expectedUpdatedAt: first.body.updatedAt }).expect(200);
    expect(await load(id)).toMatchObject({ currentProblem: 'Texto A', riskFactors: 'Texto B' });
    // La versión no se audita como un campo.
    const fields = (await audits(id)).map((a: any) => a.metadata.updatedFields);
    expect(fields).toHaveLength(2);
    expect(fields).toEqual(expect.arrayContaining([['currentProblem'], ['riskFactors']]));
  });

  it('la misma versión con otra zona horaria también vale', async () => {
    const id = await patient({});
    const local = new Date(new Date((await load(id)).updatedAt).getTime() + 3_600_000).toISOString().replace('Z', '+01:00');
    await save(id, { currentProblem: 'Texto A', expectedUpdatedAt: local }).expect(200);
  });

  it('con una versión anterior: 409 sin contenido, sin escribir y sin auditar', async () => {
    const id = await patient({});
    const { updatedAt } = await load(id);
    await save(id, { currentProblem: 'Texto de otra persona', expectedUpdatedAt: updatedAt }).expect(200);
    const [before, total] = [await row(id), await prisma.auditLog.count({ where: { workspaceId: ws } })];
    expectConflict(await save(id, { currentProblem: 'Texto propio', expectedUpdatedAt: updatedAt }));
    expect(await row(id)).toEqual(before);
    expect(await prisma.auditLog.count({ where: { workspaceId: ws } })).toBe(total);
  });

  it('null: crea la primera historia; si ya la hay, 409 y no se toca', async () => {
    const id = await patient();
    expect((await load(id)).updatedAt).toBeNull();
    await save(id, { currentProblem: 'Texto A', expectedUpdatedAt: null }).expect(200);
    const before = await row(id);
    expectConflict(await save(id, { currentProblem: 'Texto B', expectedUpdatedAt: null }));
    expect(await row(id)).toEqual(before);
    expect(await audits(id)).toHaveLength(1);
  });

  it('con versión pero sin historia: 409 y no se crea', async () => {
    const id = await patient();
    expectConflict(await save(id, { currentProblem: 'Texto A', expectedUpdatedAt: new Date().toISOString() }));
    expect(await row(id)).toBeNull();
  });

  it('sin el campo se guarda como hasta ahora, con historia y sin ella', async () => {
    for (const id of [await patient({}), await patient()]) {
      await save(id, { currentProblem: 'Texto A' }).expect(200);
      await save(id, { currentProblem: 'Texto B' }).expect(200);
      expect(await load(id)).toMatchObject({ currentProblem: 'Texto B' });
    }
  });

  it.each([['con la misma versión', true], ['los dos primeros, con null', false]])('dos guardados a la vez (%s): entra uno y el otro recibe 409', async (_name, existing) => {
    for (let i = 0; i < ROUNDS; i += 1) {
      const id = await patient(existing ? {} : undefined);
      const expectedUpdatedAt = (await load(id)).updatedAt;
      const results = await Promise.all(['Texto A', 'Texto B'].map((currentProblem) => save(id, { currentProblem, expectedUpdatedAt })));
      expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
      expectConflict(results.find((r) => r.status === 409)!);
      expect((await load(id)).currentProblem).toBe(results.find((r) => r.status === 200)!.body.currentProblem);
      expect(await audits(id)).toHaveLength(1);
    }
  });

  it.each([['sin el campo', {}], ['con null', { expectedUpdatedAt: null }]])('si otra persona crea la historia justo antes (%s): 409 y se conserva la suya', async (_name, version) => {
    const id = await patient();
    beforeCreate = () => prisma.clinicalHistory.create({ data: { patientId: id } });
    expectConflict(await save(id, { currentProblem: 'Texto propio', ...version }));
    expect(await row(id)).toMatchObject({ currentProblem: null });
    expect(await audits(id)).toHaveLength(0);
  });

  it('dos primeros guardados a la vez sin el campo: nunca un error del servidor', async () => {
    for (let i = 0; i < ROUNDS; i += 1) {
      const id = await patient();
      const statuses = (await Promise.all(['Texto A', 'Texto B'].map((currentProblem) => save(id, { currentProblem })))).map((r) => r.status);
      expect(statuses).toContain(200);
      expect(statuses.every((status) => [200, 409].includes(status))).toBe(true);
      expect(await audits(id)).toHaveLength(statuses.filter((status) => status === 200).length);
    }
  });

  it('el permiso y el archivado mandan sobre la versión', async () => {
    const id = await patient({});
    const before = await row(id);
    const old = { currentProblem: 'Texto propio', expectedUpdatedAt: '2020-01-01T00:00:00.000Z' };
    for (const actor of ['colleague', 'owner', 'assistant']) expect([actor, (await save(id, old, actor)).status]).toEqual([actor, 403]);
    expect((await save(id, old, 'elsewhere')).status).toBe(404);
    await prisma.patient.update({ where: { id }, data: { status: 'ARCHIVED' } });
    expect((await save(id, old)).status).toBe(400);
    expect(await row(id)).toEqual(before);
  });

  it('una versión mal escrita se rechaza con 400', async () => {
    const id = await patient({});
    for (const expectedUpdatedAt of ['', 'ayer', '2026-12-24', '2026-12-24T10:00:00', '2026-02-30T10:00:00Z', 5, true, {}]) {
      expect([expectedUpdatedAt, (await save(id, { currentProblem: 'Texto A', expectedUpdatedAt })).status]).toEqual([expectedUpdatedAt, 400]);
    }
    expect(await audits(id)).toHaveLength(0);
  });

  it('si el paciente sale del espacio justo antes de escribir: 404 y no se crea', async () => {
    const id = await patient();
    const other = await prisma.workspace.create({ data: { name: `Espacio ficticio ${run}` } });
    beforeWrite = () => prisma.patient.update({ where: { id }, data: { workspaceId: other.id } });
    // La relectura final también daría 404: se exige además que no se llegue a intentar la creación.
    const attempted = jest.fn(async () => undefined);
    beforeCreate = attempted;
    expect((await save(id, { currentProblem: 'Texto A', expectedUpdatedAt: null })).status).toBe(404);
    expect(attempted).not.toHaveBeenCalled();
    expect(await row(id)).toBeNull();
    expect(await audits(id)).toHaveLength(0);
  });

  it.each([['con historia', true], ['sin historia', false]])('si la auditoría falla (%s), no se guarda nada', async (_name, existing) => {
    const id = await patient(existing ? {} : undefined);
    const before = await row(id);
    const { updatedAt } = await load(id);
    failAudit = true;
    expect((await save(id, { currentProblem: 'Texto A', expectedUpdatedAt: updatedAt })).status).toBe(500);
    expect(await row(id)).toEqual(before);
    failAudit = false;
    await save(id, { currentProblem: 'Texto A', expectedUpdatedAt: updatedAt }).expect(200);
    expect(await audits(id)).toHaveLength(1);
  });
});
