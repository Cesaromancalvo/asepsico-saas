import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import { hash } from 'bcryptjs';
import * as cookieParser from 'cookie-parser';
import { randomUUID } from 'node:crypto';
import request = require('supertest');
import { LOGIN_LOCK_MINUTES, LOGIN_MAX_FAILURES } from '../src/auth/login-lock';
import { applyTrustProxy } from '../src/config/trust-proxy';

/**
 * Espera por cuenta en POST /portal/auth/login contra PostgreSQL REAL, con dos instancias de la app
 * completa y una IP distinta por petición. Solo con RACE_DATABASE_URL (BD DESECHABLE ya migrada).
 * Datos 100 % ficticios.
 */
const url = process.env.RACE_DATABASE_URL;
if (process.env.RACE_DATABASE_REQUIRED === '1' && !url) {
  throw new Error('RACE_DATABASE_REQUIRED=1 pero RACE_DATABASE_URL no está definida: la espera por cuenta del portal no puede omitirse aquí.');
}
const describeDb = url ? describe : describe.skip;
jest.setTimeout(120_000);

describeDb('espera por cuenta en el login del portal (PostgreSQL real, dos instancias)', () => {
  const run = randomUUID();
  const PASSWORD = 'ClaveFicticia-Correcta-1';
  const WRONG = 'ClaveFicticia-Errada-1';
  const REJECTED = { statusCode: 401, message: 'Credenciales incorrectas', error: 'Unauthorized' };
  const previousUrl = process.env.DATABASE_URL;
  const apps: INestApplication[] = [];
  let prisma: PrismaClient;
  let ws: string;
  let passwordHash: string;
  let account: { id: string; email: string; patientId: string };
  let turn = 0;
  let ipCounter = 0;

  const freshIp = () => { ipCounter += 1; return `10.8.${(ipCounter >> 8) & 255}.${ipCounter & 255}`; };
  const login = (password: string, email = account.email) =>
    request(apps[turn++ % 2].getHttpServer()).post('/api/v1/portal/auth/login').set('X-Forwarded-For', freshIp()).send({ email, password });
  const row = () => prisma.patientPortalAccount.findUniqueOrThrow({ where: { id: account.id }, select: { failedLoginAttempts: true, lockedUntil: true } });
  const fail = async (times: number) => { for (let i = 0; i < times; i += 1) expect((await login(WRONG)).body).toEqual(REJECTED); };
  const createAccount = async () => {
    const patient = await prisma.patient.create({ data: { workspaceId: ws, firstName: 'Paciente', lastName: 'Ficticio' } });
    return prisma.patientPortalAccount.create({
      data: { workspaceId: ws, patientId: patient.id, email: `${randomUUID()}@example.test`, passwordHash, mustChangePassword: false },
      select: { id: true, email: true, patientId: true },
    });
  };

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    prisma = new PrismaClient({ datasourceUrl: url });
    passwordHash = await hash(PASSWORD, 4);
    ws = (await prisma.workspace.create({ data: { name: `Consulta ficticia ${run}` } })).id;
    const { AppModule } = await import('../src/app.module');
    for (let i = 0; i < 2; i += 1) {
      const app = (await Test.createTestingModule({ imports: [AppModule] }).compile()).createNestApplication({ logger: false });
      applyTrustProxy(app.getHttpAdapter().getInstance(), { NODE_ENV: 'production', TRUST_PROXY: 'loopback' } as any);
      app.setGlobalPrefix('api/v1');
      app.use(cookieParser());
      app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
      await app.listen(0, '127.0.0.1');
      apps.push(app);
    }
  });
  beforeEach(async () => { account = await createAccount(); });
  afterAll(async () => {
    for (const app of apps) await app.close();
    await prisma?.$disconnect();
    if (previousUrl === undefined) delete process.env.DATABASE_URL; else process.env.DATABASE_URL = previousUrl;
  });

  it('5 fallos desde IP distintas → en espera 15 minutos, también con la contraseña correcta', async () => {
    await fail(LOGIN_MAX_FAILURES);
    const res = await login(PASSWORD);
    expect([res.status, res.body, res.headers['set-cookie']]).toEqual([401, REJECTED, undefined]);
    const minutes = ((await row()).lockedUntil!.getTime() - Date.now()) / 60_000;
    expect(minutes).toBeGreaterThan(LOGIN_LOCK_MINUTES - 1);
    expect(minutes).toBeLessThanOrEqual(LOGIN_LOCK_MINUTES + 0.1);
  });

  it('la misma respuesta en espera, con cuenta inexistente o desactivada y con paciente archivado o bloqueado', async () => {
    const shape = (r: request.Response) => ({ status: r.status, body: r.body, names: Object.keys(r.headers).filter((h) => h !== 'date').sort() });
    const normal = shape(await login(WRONG));
    expect(normal.body).toEqual(REJECTED);
    const answers = [shape(await login(PASSWORD, `${randomUUID()}@example.test`))];
    for (const status of ['ARCHIVED', 'BLOCKED'] as const) {
      const other = await createAccount();
      await prisma.patient.update({ where: { id: other.patientId }, data: { status } });
      answers.push(shape(await login(PASSWORD, other.email)));
    }
    const inactive = await createAccount();
    await prisma.patientPortalAccount.update({ where: { id: inactive.id }, data: { isActive: false } });
    answers.push(shape(await login(PASSWORD, inactive.email)));
    await fail(LOGIN_MAX_FAILURES - 1);
    answers.push(shape(await login(WRONG)), shape(await login(PASSWORD)));
    for (const answer of answers) expect(answer).toEqual(normal);
  });

  it('20 fallos simultáneos cuentan todos hasta la espera, y 4 no la activan', async () => {
    await Promise.all(Array.from({ length: LOGIN_MAX_FAILURES - 1 }, () => login(WRONG)));
    expect(await row()).toEqual({ failedLoginAttempts: LOGIN_MAX_FAILURES - 1, lockedUntil: null });
    await Promise.all(Array.from({ length: 20 }, () => login(WRONG)));
    expect((await row()).lockedUntil).not.toBeNull();
    await login(PASSWORD).expect(401);
  });

  it('los intentos durante la espera no la alargan; al terminar se entra y el contador vuelve a cero', async () => {
    await fail(LOGIN_MAX_FAILURES);
    const before = await row();
    await fail(LOGIN_MAX_FAILURES);
    await login(PASSWORD).expect(401);
    expect(await row()).toEqual(before);
    await prisma.patientPortalAccount.update({ where: { id: account.id }, data: { lockedUntil: new Date(Date.now() - 1000) } });
    const res = await login(PASSWORD);
    expect(res.status).toBeLessThan(300);
    expect(await row()).toEqual({ failedLoginAttempts: 0, lockedUntil: null });
    expect((await prisma.patientPortalAccount.findUniqueOrThrow({ where: { id: account.id } })).lastLoginAt!.getTime()).toBeGreaterThan(Date.now() - 60_000);
  });

  it('una espera anterior ya vencida, con el contador en 5, no vuelve a activarse al primer fallo', async () => {
    await prisma.patientPortalAccount.update({ where: { id: account.id }, data: { failedLoginAttempts: 5, lockedUntil: new Date(Date.now() - 1000) } });
    await fail(1);
    expect(await row()).toEqual({ failedLoginAttempts: 1, lockedUntil: null });
  });

  it('solo se escribe en la cuenta de su propio espacio y paciente', async () => {
    const { settlePortalLoginAttempt } = await import('../src/portal/portal-login-lock');
    const scope = { id: account.id, workspaceId: ws, patientId: account.patientId };
    for (const other of [{ ...scope, workspaceId: 'otro-espacio' }, { ...scope, patientId: 'otro-paciente' }]) {
      expect(await settlePortalLoginAttempt(prisma as any, other, false)).toBe(false);
      expect(await settlePortalLoginAttempt(prisma as any, other, true)).toBe(false);
    }
    expect(await row()).toEqual({ failedLoginAttempts: 0, lockedUntil: null });
  });

  it('los fallos de una cuenta no afectan a otra', async () => {
    await fail(LOGIN_MAX_FAILURES);
    account = await createAccount();
    expect((await login(PASSWORD)).status).toBeLessThan(300);
  });
});
