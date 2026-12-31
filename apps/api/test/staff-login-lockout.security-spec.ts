import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import { getRounds, hash } from 'bcryptjs';
import * as cookieParser from 'cookie-parser';
import request = require('supertest');
import { LOGIN_KNOWN_IP_DAYS, LOGIN_LOCKED_ACTION, LOGIN_LOCK_MINUTES, LOGIN_MAX_FAILURES, UNKNOWN_ACCOUNT_HASH } from '../src/auth/login-lock';
import { STAFF_BCRYPT_COST } from '../src/auth/password-policy';
import { applyTrustProxy } from '../src/config/trust-proxy';

/**
 * Espera por cuenta en POST /auth/login contra PostgreSQL REAL, con DOS instancias de la app completa
 * sobre la misma BD y una IP distinta por petición (X-Forwarded-For, TRUST_PROXY=loopback).
 * Solo con RACE_DATABASE_URL (BD DESECHABLE ya migrada). Datos 100 % ficticios.
 */
const url = process.env.RACE_DATABASE_URL;
if (process.env.RACE_DATABASE_REQUIRED === '1' && !url) {
  throw new Error('RACE_DATABASE_REQUIRED=1 pero RACE_DATABASE_URL no está definida: la espera por cuenta del login no puede omitirse aquí.');
}
const describeDb = url ? describe : describe.skip;
jest.setTimeout(120_000);

it('la cuenta desconocida se compara contra un hash con el coste de las reales', () => {
  expect(UNKNOWN_ACCOUNT_HASH).toHaveLength(60);
  expect(getRounds(UNKNOWN_ACCOUNT_HASH)).toBe(STAFF_BCRYPT_COST);
});

describeDb('espera por cuenta en el login del personal (PostgreSQL real, dos instancias)', () => {
  const run = `login-lock-${Date.now()}`;
  const PASSWORD = 'ClaveFicticia-Correcta-1';
  const WRONG = 'ClaveFicticia-Errada-1';
  const REJECTED = { statusCode: 401, message: 'Credenciales incorrectas', error: 'Unauthorized' };
  const previousUrl = process.env.DATABASE_URL;
  let prisma: PrismaClient;
  let apps: INestApplication[] = [];
  let ws: string;
  let passwordHash: string;
  let user: { id: string; email: string };
  let turn = 0;
  let ipCounter = 0;

  const freshIp = () => { ipCounter += 1; return `10.${(ipCounter >> 16) & 255}.${(ipCounter >> 8) & 255}.${ipCounter & 255}`; };
  /** Alterna entre las dos instancias. */
  const login = (password: string, ip = freshIp(), email = user.email) =>
    request(apps[turn++ % 2].getHttpServer()).post('/api/v1/auth/login').set('X-Forwarded-For', ip).send({ email, password });
  const row = () => prisma.user.findUniqueOrThrow({ where: { id: user.id }, select: { loginFailedAttempts: true, loginLockedUntil: true } });
  const audits = () => prisma.auditLog.findMany({ where: { workspaceId: ws, entityId: user.id, action: LOGIN_LOCKED_ACTION } });
  const fail = async (times: number) => { for (let i = 0; i < times; i += 1) expect((await login(WRONG)).body).toEqual(REJECTED); };
  const expire = () => prisma.user.update({ where: { id: user.id }, data: { loginLockedUntil: new Date(Date.now() - 1000) } });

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

  beforeEach(async () => {
    const email = `${run}-${ipCounter}-${Math.random().toString(36).slice(2)}@example.test`;
    user = await prisma.user.create({ data: { email, passwordHash, firstName: 'Titular', lastName: 'Ficticia' } });
    await prisma.workspaceMember.create({ data: { workspaceId: ws, userId: user.id, role: 'OWNER', isClinician: true } });
  });

  afterAll(async () => {
    for (const app of apps) await app.close();
    await prisma?.$disconnect();
    if (previousUrl === undefined) delete process.env.DATABASE_URL; else process.env.DATABASE_URL = previousUrl;
  });

  it('6 fallos desde IP distintas → en espera: ni la contraseña correcta entra desde una IP nueva', async () => {
    await fail(LOGIN_MAX_FAILURES + 1);
    const res = await login(PASSWORD);
    expect([res.status, res.body, res.headers['set-cookie']]).toEqual([401, REJECTED, undefined]);
    const { loginFailedAttempts, loginLockedUntil } = await row();
    expect(loginFailedAttempts).toBe(0);
    const minutes = (loginLockedUntil!.getTime() - Date.now()) / 60_000;
    expect(minutes).toBeGreaterThan(LOGIN_LOCK_MINUTES - 1);
    expect(minutes).toBeLessThanOrEqual(LOGIN_LOCK_MINUTES + 0.1);
  });

  it('con 4 fallos no hay espera y un acceso correcto pone el contador a cero', async () => {
    await fail(LOGIN_MAX_FAILURES - 1);
    expect((await row()).loginFailedAttempts).toBe(LOGIN_MAX_FAILURES - 1);
    await login(PASSWORD).expect(200);
    expect(await row()).toEqual({ loginFailedAttempts: 0, loginLockedUntil: null });
    expect(await audits()).toHaveLength(0);
  });

  it('la misma respuesta con cuenta en espera, cuenta normal y cuenta inexistente', async () => {
    const ghost = `${run}-inexistente@example.test`;
    const shape = (r: request.Response) => ({
      status: r.status, body: r.body, length: r.headers['content-length'],
      names: Object.keys(r.headers).filter((h) => h !== 'date' && h !== 'etag').sort(),
    });
    const normal = shape(await login(WRONG));
    const answers = [];
    for (let i = 0; i < LOGIN_MAX_FAILURES + 1; i += 1) answers.push(shape(await login(WRONG, freshIp(), ghost)));
    await fail(LOGIN_MAX_FAILURES - 1);
    answers.push(shape(await login(WRONG)), shape(await login(PASSWORD)));
    for (const answer of answers) expect(answer).toEqual(normal);
  });

  it('los intentos durante la espera no la alargan, y al terminar se entra', async () => {
    await fail(LOGIN_MAX_FAILURES);
    const before = await row();
    await fail(LOGIN_MAX_FAILURES * 2);
    await login(PASSWORD).expect(401);
    expect(await row()).toEqual(before);
    await expire();
    await login(PASSWORD).expect(200);
    expect(await row()).toEqual({ loginFailedAttempts: 0, loginLockedUntil: null });
  });

  it('al terminar la espera el contador empieza de cero', async () => {
    await fail(LOGIN_MAX_FAILURES);
    await expire();
    await fail(1);
    expect(await row()).toEqual({ loginFailedAttempts: 1, loginLockedUntil: null });
  });

  it('desde una IP con la que ya abrió sesión, la titular entra durante la espera y esta sigue para el resto', async () => {
    const home = freshIp();
    await login(PASSWORD, home).expect(200);
    await fail(LOGIN_MAX_FAILURES);
    const { loginLockedUntil } = await row();
    await login(WRONG, home).expect(401);
    await login(PASSWORD, home).expect(200);
    await login(PASSWORD).expect(401);
    expect((await row()).loginLockedUntil).toEqual(loginLockedUntil);
  });

  it('esa IP deja de contar pasado el plazo, y nunca vale la de otra cuenta', async () => {
    const old = freshIp();
    await login(PASSWORD, old).expect(200);
    await prisma.refreshToken.updateMany({ where: { userId: user.id }, data: { createdAt: new Date(Date.now() - (LOGIN_KNOWN_IP_DAYS + 1) * 86_400_000) } });
    const other = await prisma.user.create({ data: { email: `${run}-otra-${ipCounter}@example.test`, passwordHash, firstName: 'Otra', lastName: 'Ficticia' } });
    await prisma.workspaceMember.create({ data: { workspaceId: ws, userId: other.id, role: 'OWNER', isClinician: true } });
    const foreign = freshIp();
    await login(PASSWORD, foreign, other.email).expect(200);
    await fail(LOGIN_MAX_FAILURES);
    await login(PASSWORD, old).expect(401);
    await login(PASSWORD, foreign).expect(401);
  });

  it('una sesión abierta sigue renovándose durante la espera', async () => {
    const session = await login(PASSWORD).expect(200);
    const cookies = (session.headers['set-cookie'] as unknown as string[]).map((c) => c.split(';')[0]);
    const csrf = cookies.find((c) => c.startsWith('csrf_token='))!.split('=')[1];
    await fail(LOGIN_MAX_FAILURES);
    await request(apps[0].getHttpServer()).post('/api/v1/auth/refresh').set('Cookie', cookies.join('; ')).set('x-csrf-token', csrf).expect((r) => expect(r.status).toBeLessThan(300));
  });

  it('cambiar la contraseña termina la espera', async () => {
    const { PasswordService } = await import('../src/auth/password.service');
    await fail(LOGIN_MAX_FAILURES);
    const newPassword = 'ClaveFicticia-Renovada-2';
    await apps[0].get(PasswordService, { strict: false }).changePassword({ userId: user.id, workspaceId: ws }, { currentPassword: PASSWORD, newPassword } as any, {});
    expect(await row()).toEqual({ loginFailedAttempts: 0, loginLockedUntil: null });
    await login(newPassword).expect(200);
  });

  it('30 fallos simultáneos en dos instancias: una sola espera y una sola auditoría, sin datos personales', async () => {
    const results = await Promise.all(Array.from({ length: 30 }, () => login(WRONG)));
    expect(results.every((r) => r.status === 401)).toBe(true);
    const logs = await audits();
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ workspaceId: ws, actorId: null, entityType: 'User', metadata: { failedAttempts: LOGIN_MAX_FAILURES, lockMinutes: LOGIN_LOCK_MINUTES } });
    expect(JSON.stringify(logs)).not.toContain(user.email);
    expect(JSON.stringify(logs)).not.toContain(WRONG);
    await login(PASSWORD).expect(401);
  });

  it('si no se puede auditar, la espera tampoco se guarda', async () => {
    await fail(LOGIN_MAX_FAILURES - 1);
    const { settleLoginAttempt } = await import('../src/auth/login-lock');
    await expect(settleLoginAttempt(prisma as any, { userId: user.id, workspaceId: 'espacio-inexistente' }, false, false, {})).rejects.toThrow();
    expect(await row()).toEqual({ loginFailedAttempts: LOGIN_MAX_FAILURES - 1, loginLockedUntil: null });
  });

  it('los fallos de una cuenta no afectan a otra', async () => {
    const victim = user;
    await fail(LOGIN_MAX_FAILURES);
    user = await prisma.user.create({ data: { email: `${run}-vecina@example.test`, passwordHash, firstName: 'Vecina', lastName: 'Ficticia' } });
    await prisma.workspaceMember.create({ data: { workspaceId: ws, userId: user.id, role: 'OWNER', isClinician: true } });
    expect(user.id).not.toBe(victim.id);
    await login(PASSWORD).expect(200);
  });
});
