import { INestApplication } from '@nestjs/common';
import { JwtModule, JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import * as cookieParser from 'cookie-parser';
import request = require('supertest');
import { AuthController } from '../src/auth/auth.controller';
import { AuthService } from '../src/auth/auth.service';
import { MfaService } from '../src/auth/mfa.service';
import { PasswordService } from '../src/auth/password.service';
import { RegistrationService } from '../src/auth/registration.service';
import { hashToken } from '../src/auth/token.util';
import { PrismaService } from '../src/database/prisma.service';
import { PortalController } from '../src/portal/portal.controller';
import { PortalService } from '../src/portal/portal.service';

/**
 * Cierre de sesión con PostgreSQL REAL: se cierra la sesión entera, con el access token caducado y con
 * renovaciones a la vez. Solo con RACE_DATABASE_URL (BD desechable ya migrada); con
 * RACE_DATABASE_REQUIRED=1 su ausencia hace fallar la suite. Datos 100 % ficticios.
 */
const url = process.env.RACE_DATABASE_URL;
if (process.env.RACE_DATABASE_REQUIRED === '1' && !url) {
  throw new Error('RACE_DATABASE_REQUIRED=1 pero RACE_DATABASE_URL no está definida: el test de cierre de sesión no puede omitirse aquí.');
}
const describeDb = url ? describe : describe.skip;
jest.setTimeout(120_000);

const SECRET = 'secreto-ficticio-de-mas-de-32-caracteres-cierre';
const CSRF = 'csrf-ficticio';
const ROUNDS = 100;

describeDb('Cierre de sesión (PostgreSQL real)', () => {
  const run = `cierre-${Date.now()}`;
  let prisma: PrismaClient;
  let app: INestApplication;
  let auth: AuthService;
  let ws: string; let otherWs: string; let userId: string; let otherUserId: string;
  let user: any; let otherUser: any;
  /** Se ejecuta una vez, cuando la renovación ya ha gastado su token y aún no ha emitido el siguiente. */
  let betweenClaimAndIssue: (() => Promise<unknown>) | null = null;
  let failClosing = false;

  beforeAll(async () => {
    prisma = new PrismaClient({ datasourceUrl: url });
    ws = (await prisma.workspace.create({ data: { name: `Consulta ${run}` } })).id;
    otherWs = (await prisma.workspace.create({ data: { name: `Otra consulta ${run}` } })).id;
    user = await prisma.user.create({ data: { email: `${run}-a@example.test`, passwordHash: 'x', firstName: 'Titular', lastName: 'Ficticia' } });
    otherUser = await prisma.user.create({ data: { email: `${run}-b@example.test`, passwordHash: 'x', firstName: 'Otra', lastName: 'Ficticia' } });
    userId = user.id; otherUserId = otherUser.id;
    for (const [workspaceId, id] of [[ws, userId], [otherWs, userId], [ws, otherUserId]]) {
      await prisma.workspaceMember.create({ data: { workspaceId, userId: id, role: 'OWNER', isClinician: true } });
    }
    const hooked = prisma.$extends({ query: {
      workspaceMember: { async findFirst({ args, query }) {
        if (betweenClaimAndIssue) { const step = betweenClaimAndIssue; betweenClaimAndIssue = null; await step(); }
        return query(args);
      } },
      exceptionalAccessJustification: { async updateMany({ args, query }) {
        if (failClosing) throw new Error('fallo ficticio');
        return query(args);
      } },
    } });
    const moduleRef = await Test.createTestingModule({
      imports: [JwtModule.register({ secret: SECRET, signOptions: { expiresIn: '15m' } })],
      controllers: [AuthController, PortalController],
      providers: [
        AuthService, { provide: PrismaService, useValue: hooked }, { provide: MfaService, useValue: {} },
        { provide: RegistrationService, useValue: {} }, { provide: PasswordService, useValue: {} }, { provide: PortalService, useValue: {} },
      ],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    app.setGlobalPrefix('api/v1');
    app.use(cookieParser());
    // Puerto propio en 127.0.0.1 para toda la suite: con uno nuevo por petición, otro proceso podía contestar.
    await app.listen(0, '127.0.0.1');
    auth = moduleRef.get(AuthService);
  });

  afterEach(() => { betweenClaimAndIssue = null; failClosing = false; });

  afterAll(async () => {
    await app?.close();
    if (prisma && ws) {
      const inRun = { workspaceId: { in: [ws, otherWs] } };
      await prisma.exceptionalAccessJustification.deleteMany({ where: inRun });
      await prisma.refreshToken.deleteMany({ where: inRun });
      await prisma.patient.deleteMany({ where: inRun });
      await prisma.workspaceMember.deleteMany({ where: inRun });
      await prisma.user.deleteMany({ where: { id: { in: [userId, otherUserId] } } });
      await prisma.workspace.deleteMany({ where: { id: { in: [ws, otherWs] } } });
    }
    await prisma?.$disconnect();
  });

  const signIn = (who = user, workspaceId = ws) => auth.issueSession(who, workspaceId, 'OWNER', {});
  const familyOf = async (raw: string) => (await prisma.refreshToken.findUniqueOrThrow({ where: { tokenHash: hashToken(raw) } })).family;
  const live = (family: string) => prisma.refreshToken.count({ where: { family, revokedAt: null, expiresAt: { gt: new Date() } } });
  const works = async (raw: string) => auth.refresh(raw, {}).then(() => true, () => false);
  const logout = (cookies: Record<string, string>, csrf: string | null = CSRF) => {
    const r = request(app.getHttpServer()).post('/api/v1/auth/logout')
      .set('Cookie', Object.entries({ csrf_token: CSRF, ...cookies }).map(([k, v]) => `${k}=${v}`).join('; '));
    return csrf === null ? r : r.set('x-csrf-token', csrf);
  };
  const cleared = (res: request.Response) => (([] as string[]).concat(res.headers['set-cookie'] ?? []))
    .filter((c) => /^[^=]+=;.*Expires=Thu, 01 Jan 1970/.test(c)).map((c) => c.split('=')[0]).sort();
  const ALL_COOKIES = ['access_token', 'csrf_token', 'refresh_token'];
  const exceptionalAccess = async (family: string, actorId = userId, workspaceId = ws) => {
    const patient = await prisma.patient.create({ data: { workspaceId, firstName: 'Paciente', lastName: 'Ficticio' } });
    const later = new Date(Date.now() + 3_600_000);
    return (await prisma.exceptionalAccessJustification.create({ data: {
      workspaceId, patientId: patient.id, actorId, actorRole: 'OWNER', actorIsClinician: true, reasonCode: 'CONTINUITY_OF_CARE',
      justification: 'ficticia', authSessionId: family, expiresAt: later, retentionUntil: later, ownerCountAtCreation: 1,
    } })).id;
  };
  const access = (id: string) => prisma.exceptionalAccessJustification.findUniqueOrThrow({ where: { id }, select: { closedAt: true, closeReason: true } });

  it('sin access token (caducado): cierra con el refresh token, borra las cookies y cierra el acceso excepcional', async () => {
    const s = await signIn(); const family = await familyOf(s.refreshToken); const exceptional = await exceptionalAccess(family);
    const res = await logout({ refresh_token: s.refreshToken });
    expect(res.status).toBe(200);
    expect(cleared(res)).toEqual(ALL_COOKIES);
    expect(await live(family)).toBe(0);
    expect(await works(s.refreshToken)).toBe(false);
    expect(await access(exceptional)).toEqual({ closedAt: expect.any(Date), closeReason: 'LOGOUT' });
  });

  it('con un access token caducado en la cookie, también', async () => {
    const s = await signIn();
    const expired = app.get(JwtService).sign({ sub: userId, workspaceId: ws, role: 'OWNER', sid: 'otra' }, { expiresIn: -60 });
    expect((await logout({ access_token: expired, refresh_token: s.refreshToken })).status).toBe(200);
    expect(await works(s.refreshToken)).toBe(false);
  });

  it('con un refresh token ya gastado: cierra el vigente de la misma sesión', async () => {
    const first = await signIn(); const family = await familyOf(first.refreshToken);
    const second = await auth.refresh(first.refreshToken, {});
    expect((await logout({ refresh_token: first.refreshToken })).status).toBe(200);
    expect(await live(family)).toBe(0);
    expect(await works(second.refreshToken)).toBe(false);
  });

  it('solo con el access token vigente (sin cookie de refresco) cierra su sesión', async () => {
    const s = await signIn();
    expect((await logout({ access_token: s.accessToken })).status).toBe(200);
    expect(await works(s.refreshToken)).toBe(false);
  });

  it.each([['sin cabecera', null], ['con otra', 'distinto']])('CSRF %s: 403, no se cierra nada ni se borra ninguna cookie', async (_name, csrf) => {
    const s = await signIn(); const family = await familyOf(s.refreshToken); const exceptional = await exceptionalAccess(family);
    const res = await logout({ access_token: s.accessToken, refresh_token: s.refreshToken }, csrf);
    expect(res.status).toBe(403);
    expect(cleared(res)).toEqual([]);
    expect(await live(family)).toBe(1);
    expect((await access(exceptional)).closedAt).toBeNull();
    expect(await works(s.refreshToken)).toBe(true);
  });

  it('tokens desconocidos o de otro tipo: 200, se borran las cookies y no se cierra nada', async () => {
    const s = await signIn(); const family = await familyOf(s.refreshToken);
    const pending = app.get(JwtService).sign({ sub: userId, workspaceId: ws, sid: family, kind: 'mfa_pending' });
    const res = await logout({ refresh_token: 'no-existe', access_token: pending });
    expect(res.status).toBe(200);
    expect(cleared(res)).toEqual(ALL_COOKIES);
    expect(await live(family)).toBe(1);
  });

  it('si el cierre falla, no queda a medias y las cookies se borran igualmente', async () => {
    const s = await signIn(); const family = await familyOf(s.refreshToken);
    failClosing = true;
    const res = await logout({ refresh_token: s.refreshToken });
    expect(res.status).toBe(500);
    expect(cleared(res)).toEqual(ALL_COOKIES);
    expect(await live(family)).toBe(1);
  });

  it('no afecta a otra sesión de la misma persona, a su otro espacio ni a otra persona', async () => {
    const mine = await signIn();
    const others = [await signIn(), await signIn(user, otherWs), await signIn(otherUser)];
    const owners = [[userId, ws], [userId, otherWs], [otherUserId, ws]];
    const accesses = await Promise.all(others.map(async (o, i) => exceptionalAccess(await familyOf(o.refreshToken), owners[i][0], owners[i][1])));
    await logout({ refresh_token: mine.refreshToken, access_token: mine.accessToken });
    for (const id of accesses) expect((await access(id)).closedAt).toBeNull();
    for (const o of others) expect(await works(o.refreshToken)).toBe(true);
  });

  it('una renovación a medias cuando se cierra la sesión no emite otro token', async () => {
    const s = await signIn(); const family = await familyOf(s.refreshToken);
    betweenClaimAndIssue = () => logout({ refresh_token: s.refreshToken }).expect(200);
    await expect(auth.refresh(s.refreshToken, {})).rejects.toMatchObject({ status: 401 });
    expect(await prisma.refreshToken.count({ where: { family } })).toBe(1);
    expect(await live(family)).toBe(0);
  });

  /** Los tokens que ha llegado a recibir el navegador, más los vivos en la BD: ninguno puede servir. */
  async function expectClosed(family: string, results: PromiseSettledResult<any>[], known: string[]) {
    const alive = await live(family);
    const raws = [...known, ...results.flatMap((r) => (r.status === 'fulfilled' && r.value?.refreshToken ? [r.value.refreshToken] : []))];
    const usable = (await Promise.all(raws.map(works))).filter(Boolean).length;
    return alive + usable;
  }

  it(`dos renovaciones simultáneas y después el cierre: no sobrevive ninguna sesión (${ROUNDS} rondas)`, async () => {
    let survivors = 0;
    for (let i = 0; i < ROUNDS; i++) {
      const s = await signIn(); const family = await familyOf(s.refreshToken);
      const results = await Promise.allSettled([auth.refresh(s.refreshToken, {}), auth.refresh(s.refreshToken, {})]);
      await logout({ refresh_token: s.refreshToken }).expect(200);
      if (await expectClosed(family, results, [s.refreshToken])) survivors++;
    }
    expect(survivors).toBe(0);
  });

  it(`renovaciones a la vez que el cierre: no sobrevive ninguna sesión (${ROUNDS} rondas)`, async () => {
    let survivors = 0;
    for (let i = 0; i < ROUNDS; i++) {
      const s = await signIn(); const family = await familyOf(s.refreshToken);
      const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
      const results = await Promise.allSettled([
        auth.refresh(s.refreshToken, {}), auth.refresh(s.refreshToken, {}),
        wait(i % 12).then(() => auth.logout(s.refreshToken)),
      ]);
      expect(results[2].status).toBe('fulfilled');
      if (await expectClosed(family, results, [s.refreshToken])) survivors++;
    }
    expect(survivors).toBe(0);
  });

  it('el token CSRF dura lo mismo que el refresh token, para poder cerrar pasados 15 minutos', async () => {
    const s = await signIn();
    const res = await request(app.getHttpServer()).post('/api/v1/auth/refresh').set('Cookie', `refresh_token=${s.refreshToken}`).expect(200);
    const expires = (name: string) => ([] as string[]).concat(res.headers['set-cookie']).find((c) => c.startsWith(`${name}=`))!.match(/Expires=([^;]+)/)![1];
    expect(expires('csrf_token')).toBe(expires('refresh_token'));
  });

  describe('portal', () => {
    const portalLogout = (csrf?: string) => {
      const r = request(app.getHttpServer()).post('/api/v1/portal/auth/logout').set('Cookie', `csrf_token=${CSRF}; portal_access_token=caducado`);
      return csrf ? r.set('x-csrf-token', csrf) : r;
    };

    it('con el token caducado cierra y borra sus cookies, sin tocar la sesión profesional', async () => {
      const staff = await signIn();
      const res = await portalLogout(CSRF);
      expect(res.status).toBeLessThan(300);
      // csrf_token puede ser la de la sesión profesional: no se toca.
      expect(cleared(res)).toEqual(['portal_access_token', 'portal_csrf_token']);
      expect(await works(staff.refreshToken)).toBe(true);
    });

    it('sin CSRF: 403 y no borra nada', async () => {
      const res = await portalLogout();
      expect(res.status).toBe(403);
      expect(cleared(res)).toEqual([]);
    });
  });
});
