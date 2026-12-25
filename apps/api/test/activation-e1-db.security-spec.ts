import { INestApplication, ValidationPipe } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import { hash } from 'bcryptjs';
import * as cookieParser from 'cookie-parser';
import request = require('supertest');
import { getJwtSecret } from '../src/auth/jwt-secret.util';
import { getCurrentLegalDocuments } from '../src/legal/legal-documents';
import { ACTIVATION_ROW_KEYS } from '../src/platform/platform-activation.view';

/**
 * Activación del E1 (arreglos 2 y 3) contra PostgreSQL REAL y con la app COMPLETA: filtros JSON de
 * la auditoría, filtros por relación en las escrituras, guards y 404 reales.
 * Como los demás *-db: solo con RACE_DATABASE_URL (BD DESECHABLE ya migrada); con
 * RACE_DATABASE_REQUIRED=1 su ausencia hace fallar la suite. Datos 100 % ficticios.
 */
const url = process.env.RACE_DATABASE_URL;
if (process.env.RACE_DATABASE_REQUIRED === '1' && !url) {
  throw new Error('RACE_DATABASE_REQUIRED=1 pero RACE_DATABASE_URL no está definida: el test de activación del E1 no puede omitirse aquí.');
}
const describeDb = url ? describe : describe.skip;
jest.setTimeout(120_000);

const DAY = 24 * 60 * 60 * 1000;
const ENV_KEYS = ['DATABASE_URL', 'PLATFORM_ADMIN_EMAILS', 'DEMO_ENVIRONMENT', 'E1_ACTIVATION_REPORT_ENABLED', 'WEB_ORIGIN'] as const;

describeDb('Activación del E1 (PostgreSQL real)', () => {
  const run = `activ-${Date.now()}`;
  const ADMIN_EMAIL = `${run}-plataforma@example.com`;
  const saved: Record<string, string | undefined> = {};
  let prisma: PrismaClient;
  let app: INestApplication;
  let jwt: JwtService;
  const ids: Record<string, string> = {};
  const now = Date.now();

  const token = (sub: string, workspaceId: string, role: string) => jwt.sign({ sub, email: 'no-se-usa@example.com', workspaceId, role, mfaEnabled: true, tv: 0 });
  const as = (t: string) => ({ Authorization: `Bearer ${t}`, Cookie: 'csrf_token=csrf-ficticio', 'x-csrf-token': 'csrf-ficticio' });
  const http = () => request(app.getHttpServer());
  const setEnv = (values: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>>) => {
    for (const [k, v] of Object.entries(values)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  };

  beforeAll(async () => {
    for (const k of ENV_KEYS) saved[k] = process.env[k];
    setEnv({ DATABASE_URL: url, PLATFORM_ADMIN_EMAILS: ADMIN_EMAIL, DEMO_ENVIRONMENT: 'true', E1_ACTIVATION_REPORT_ENABLED: 'true', WEB_ORIGIN: 'https://demo.example.test' });
    prisma = new PrismaClient({ datasourceUrl: url });
    const passwordHash = await hash('ClaveFicticia-123456', 4);
    const docs = getCurrentLegalDocuments();
    const member = async (email: string, role: 'OWNER' | 'ADMIN' | 'THERAPIST' | 'ASSISTANT', workspaceId: string) => {
      const user = await prisma.user.create({ data: { email, passwordHash, firstName: 'Usuario', lastName: 'Ficticio', totpEnabled: true } });
      await prisma.workspaceMember.create({ data: { workspaceId, userId: user.id, role, isClinician: role === 'OWNER' || role === 'THERAPIST' } });
      for (const doc of docs) await prisma.termsAcceptance.create({ data: { workspaceId, userId: user.id, documentType: doc.type, version: doc.version, textHash: doc.textHash } });
      return user.id;
    };
    const loadedAt = new Date(now - 3 * DAY);
    ids.wsA = (await prisma.workspace.create({ data: { name: `Consulta ficticia A ${run}`, sampleDataLoadedAt: loadedAt } })).id;
    ids.wsB = (await prisma.workspace.create({ data: { name: `Consulta ficticia B ${run}`, sampleDataLoadedAt: new Date(loadedAt.getTime() + 60_000) } })).id;
    ids.wsAdmin = (await prisma.workspace.create({ data: { name: `Interno ficticio ${run}`, sampleDataLoadedAt: new Date(loadedAt.getTime() + 120_000) } })).id;
    ids.wsReal = (await prisma.workspace.create({ data: { name: `Real ficticio ${run}` } })).id;
    ids.ownerA = await member(`${run}-a@example.com`, 'OWNER', ids.wsA);
    ids.ownerB = await member(`${run}-b@example.com`, 'OWNER', ids.wsB);
    ids.admin = await member(ADMIN_EMAIL, 'OWNER', ids.wsAdmin);
    ids.ownerReal = await member(`${run}-real@example.com`, 'OWNER', ids.wsReal);
    for (const role of ['ADMIN', 'THERAPIST', 'ASSISTANT'] as const) ids[role] = await member(`${run}-${role.toLowerCase()}@example.com`, role, ids.wsA);

    const audit = (workspaceId: string, actorId: string, action: string, metadata: object, daysAfterLoad: number) =>
      prisma.auditLog.create({ data: { workspaceId, actorId, action, entityType: 'Ficticio', metadata, createdAt: new Date(loadedAt.getTime() + daysAfterLoad * DAY), ipAddress: '203.0.113.9', userAgent: 'NavegadorFicticio/1.0' } });
    await audit(ids.wsA, ids.ownerA, 'SAMPLE_PORTAL_ACCESS_ISSUED', { dataset: 'E1' }, 0.1);
    await audit(ids.wsA, ids.ownerA, 'THERAPEUTIC_TASK_UPDATED', { from: 'SUBMITTED', to: 'COMPLETED', patientId: 'p-ficticio' }, 1);
    // En B: transiciones que NO son revisar, y una revisión de otra persona que no es la titular.
    await audit(ids.wsB, ids.ownerB, 'THERAPEUTIC_TASK_UPDATED', { from: 'COMPLETED', to: 'COMPLETED' }, 0.5);
    await audit(ids.wsB, ids.ownerB, 'THERAPEUTIC_TASK_UPDATED', { from: 'PENDING', to: 'IN_PROGRESS' }, 0.5);
    await audit(ids.wsB, ids.ownerA, 'THERAPEUTIC_TASK_UPDATED', { from: 'SUBMITTED', to: 'CHANGES_REQUESTED' }, 0.5);
    await audit(ids.wsB, ids.ownerB, 'MESSAGE_SENT', {}, 0.5);
    const tokenRow = (userId: string, workspaceId: string, daysAfterLoad: number) => prisma.refreshToken.create({
      data: { userId, workspaceId, tokenHash: `${run}-${Math.random()}`, family: run, expiresAt: new Date(now + DAY), createdAt: new Date(loadedAt.getTime() + daysAfterLoad * DAY), ipAddress: '203.0.113.9', userAgent: 'NavegadorFicticio/1.0' },
    });
    await tokenRow(ids.ownerA, ids.wsA, 0.01);
    await tokenRow(ids.ownerA, ids.wsA, 2);
    await tokenRow(ids.ownerB, ids.wsB, 0.01);

    // Citas: paciente de ejemplo de A, paciente NO demo de A y paciente de ejemplo de B.
    const patient = async (workspaceId: string, isDemo: boolean, therapistId: string) => {
      const p = await prisma.patient.create({ data: { workspaceId, isDemo, firstName: `Inventado${isDemo ? 'Demo' : 'Propio'}`, lastName: run } });
      const startsAt = new Date(now + 2 * DAY);
      const s = await prisma.session.create({ data: { workspaceId, patientId: p.id, therapistId, startsAt, endsAt: new Date(startsAt.getTime() + 50 * 60_000) } });
      return s.id;
    };
    ids.sDemoA = await patient(ids.wsA, true, ids.ownerA);
    ids.sOwnA = await patient(ids.wsA, false, ids.ownerA);
    ids.sDemoB = await patient(ids.wsB, true, ids.ownerB);

    const { AppModule } = await import('../src/app.module');
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    app.setGlobalPrefix('api/v1');
    app.use(cookieParser());
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    await app.listen(0, '127.0.0.1');
    jwt = new JwtService({ secret: getJwtSecret(), signOptions: { expiresIn: '15m' } });
  });

  afterAll(async () => {
    await app?.close();
    await prisma?.$disconnect();
    setEnv(saved);
  });

  afterEach(() => setEnv({ DEMO_ENVIRONMENT: 'true', E1_ACTIVATION_REPORT_ENABLED: 'true' }));

  it('informe: lista cerrada, sin cruce entre espacios, tarea revisada solo por la transición, fuera el Jefe y los reales; auditado', async () => {
    const res = await http().get('/api/v1/admin/activation').set(as(token(ids.admin, ids.wsAdmin, 'OWNER'))).expect(200);
    expect(res.headers['cache-control']).toBe('no-store');
    const ordered = await prisma.workspace.findMany({ where: { sampleDataLoadedAt: { not: null } }, orderBy: [{ sampleDataLoadedAt: 'asc' }, { id: 'asc' }], select: { id: true } });
    const alias = (id: string) => `E1-${String(ordered.findIndex((w) => w.id === id) + 1).padStart(2, '0')}`;
    const byAlias = new Map(res.body.rows.map((r: any) => [r.alias, r]));
    expect(byAlias.get(alias(ids.wsA))).toMatchObject({ portalOpened: true, taskReviewed: true, activeDays: 2, phase: 'ACTIVATED', messagesSent: 0 });
    expect(byAlias.get(alias(ids.wsB))).toMatchObject({ portalOpened: false, taskReviewed: false, activeDays: 1, phase: 'VERIFIED', messagesSent: 1 });
    expect(byAlias.has(alias(ids.wsAdmin))).toBe(false);
    for (const row of res.body.rows) expect(Object.keys(row).sort()).toEqual([...ACTIVATION_ROW_KEYS].sort());
    const body = JSON.stringify(res.body);
    for (const leak of [ids.wsA, ids.wsB, run, '203.0.113.9', 'NavegadorFicticio', 'p-ficticio', 'SUBMITTED', 'example.com']) expect(body).not.toContain(leak);

    const viewed = await prisma.platformAuditLog.findMany({ where: { actorId: ids.admin, action: 'PLATFORM_ACTIVATION_VIEWED' } });
    expect(viewed).toHaveLength(1);
    expect(viewed[0].metadata).toEqual({ workspaces: res.body.rows.length });
  });

  it('informe: 404 para OWNER, ADMIN, THERAPIST y ASSISTANT de un espacio, sin sesión, con el interruptor apagado o fuera del E1', async () => {
    for (const [sub, role] of [[ids.ownerA, 'OWNER'], [ids.ADMIN, 'ADMIN'], [ids.THERAPIST, 'THERAPIST'], [ids.ASSISTANT, 'ASSISTANT']]) {
      await http().get('/api/v1/admin/activation').set(as(token(sub, ids.wsA, role))).expect(404);
    }
    await http().get('/api/v1/admin/activation').expect(404);
    setEnv({ E1_ACTIVATION_REPORT_ENABLED: 'false' });
    await http().get('/api/v1/admin/activation').set(as(token(ids.admin, ids.wsAdmin, 'OWNER'))).expect(404);
    setEnv({ E1_ACTIVATION_REPORT_ENABLED: 'true', DEMO_ENVIRONMENT: 'false' });
    await http().get('/api/v1/admin/activation').set(as(token(ids.admin, ids.wsAdmin, 'OWNER'))).expect(404);
  });

  it('tarjeta: acciones de la propia titular, solo la URL del portal; otros roles visible=false; 404 fuera del E1', async () => {
    const res = await http().get('/api/v1/sample-data/first-steps').set(as(token(ids.ownerA, ids.wsA, 'OWNER'))).expect(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body).toEqual({ visible: true, steps: { agenda: false, taskReview: true, portal: true }, portalUrl: 'https://demo.example.test/portal/login' });
    // La titular de B no ha revisado nada (la revisión registrada en B es de otra persona).
    const b = await http().get('/api/v1/sample-data/first-steps').set(as(token(ids.ownerB, ids.wsB, 'OWNER'))).expect(200);
    expect(b.body.steps).toEqual({ agenda: false, taskReview: false, portal: false });
    for (const role of ['ADMIN', 'THERAPIST', 'ASSISTANT']) {
      const other = await http().get('/api/v1/sample-data/first-steps').set(as(token(ids[role], ids.wsA, role))).expect(200);
      expect(other.body).toEqual({ visible: false, steps: null, portalUrl: null });
    }
    setEnv({ DEMO_ENVIRONMENT: 'false' });
    await http().get('/api/v1/sample-data/first-steps').set(as(token(ids.ownerA, ids.wsA, 'OWNER'))).expect(404);
  });

  it('redate: solo citas de pacientes de ejemplo del propio espacio, idempotente, auditado; 403 a otros roles; 404 fuera del E1', async () => {
    const before = await prisma.session.findMany({ where: { id: { in: [ids.sDemoA, ids.sOwnA, ids.sDemoB] } }, select: { id: true, startsAt: true } });
    const startOf = (rows: typeof before, id: string) => rows.find((r) => r.id === id)!.startsAt.getTime();

    await http().post('/api/v1/sample-data/redate').set(as(token(ids.THERAPIST, ids.wsA, 'THERAPIST'))).expect(403);
    const res = await http().post('/api/v1/sample-data/redate').set(as(token(ids.ownerA, ids.wsA, 'OWNER'))).expect(200);
    expect(res.body).toMatchObject({ redated: true, shiftDays: 3, sessions: 1 });

    const after = await prisma.session.findMany({ where: { id: { in: [ids.sDemoA, ids.sOwnA, ids.sDemoB] } }, select: { id: true, startsAt: true } });
    expect(startOf(after, ids.sDemoA)).toBeGreaterThanOrEqual(startOf(before, ids.sDemoA) + 3 * DAY - 2 * 60 * 60_000);
    expect(startOf(after, ids.sOwnA)).toBe(startOf(before, ids.sOwnA));
    expect(startOf(after, ids.sDemoB)).toBe(startOf(before, ids.sDemoB));

    const again = await http().post('/api/v1/sample-data/redate').set(as(token(ids.ownerA, ids.wsA, 'OWNER'))).expect(200);
    expect(again.body).toEqual({ redated: false, shiftDays: 0, sessions: 0 });
    const audit = await prisma.auditLog.findMany({ where: { workspaceId: ids.wsA, action: 'SAMPLE_DATA_REDATED' } });
    expect(audit).toHaveLength(1);
    expect(audit[0].metadata).toEqual({ dataset: 'E1', shiftDays: 3, sessions: 1 });

    setEnv({ DEMO_ENVIRONMENT: 'false' });
    await http().post('/api/v1/sample-data/redate').set(as(token(ids.ownerB, ids.wsB, 'OWNER'))).expect(404);
  });
});
