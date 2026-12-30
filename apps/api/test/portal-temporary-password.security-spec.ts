import { INestApplication, RequestMethod, ValidationPipe } from '@nestjs/common';
import { GUARDS_METADATA, METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { hash } from 'bcryptjs';
import * as cookieParser from 'cookie-parser';
import { readdirSync } from 'fs';
import { join } from 'path';
import request = require('supertest');
import { encryptField } from '../src/common/crypto/field-encryption';
import { PrismaService } from '../src/database/prisma.service';
import { PortalGuard } from '../src/portal/portal.guard';
import { portalPasswordFingerprint } from '../src/portal/portal-password-fingerprint.util';
import { PortalService } from '../src/portal/portal.service';
import { fakeClinicalDb } from './support/fake-clinical-db';

/**
 * Cuenta del portal con contraseña temporal: solo puede cambiarla y cerrar sesión. Las rutas se leen de
 * los controladores, así que una ruta nueva del portal queda cubierta sin tocar este test.
 * Prueba HTTP con el guard y el servicio reales. Datos 100 % ficticios, sin base de datos.
 */
const WS = 'ws-1';
const TEMPORARY = 'TemporalFicticia1';
const OWN = 'PropiaFicticia123';
const CSRF = 'csrf-ficticio';
const at = new Date('2026-01-10');

function controllers(dir: string): any[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return controllers(path);
    if (!entry.name.endsWith('.controller.ts')) return [];
    return Object.values(require(path)).filter((value) => typeof value === 'function' && Reflect.hasMetadata(PATH_METADATA, value));
  });
}

const portalRoutes = controllers(join(__dirname, '..', 'src')).flatMap((controller) => Object.getOwnPropertyNames(controller.prototype).flatMap((name) => {
  const handler = controller.prototype[name];
  if (typeof handler !== 'function' || !Reflect.hasMetadata(PATH_METADATA, handler)) return [];
  const guards = [...(Reflect.getMetadata(GUARDS_METADATA, controller) ?? []), ...(Reflect.getMetadata(GUARDS_METADATA, handler) ?? [])];
  if (!guards.includes(PortalGuard)) return [];
  const path = [Reflect.getMetadata(PATH_METADATA, controller), Reflect.getMetadata(PATH_METADATA, handler)].join('/').split('/').filter(Boolean).join('/');
  return [{ controller, route: `${RequestMethod[Reflect.getMetadata(METHOD_METADATA, handler)]} /${path}` }];
}));
const ALLOWED = ['GET /portal/dashboard', 'PATCH /portal/password'];
const closed = portalRoutes.map((r) => r.route).filter((route) => !ALLOWED.includes(route));

describe('Portal con contraseña temporal', () => {
  let app: INestApplication;
  let db: any;
  let cookie: string;

  beforeEach(async () => {
    const temporaryHash = await hash(TEMPORARY, 4);
    const child = { workspaceId: WS, patientId: 'pat-1', createdAt: at, updatedAt: at };
    db = fakeClinicalDb({
      workspace: [{ id: WS, name: 'Consulta ficticia' }],
      patient: [{ id: 'pat-1', workspaceId: WS, firstName: 'Paciente', lastName: 'Ficticio', email: 'p@example.test', phone: null, status: 'ACTIVE', deletedAt: null, portalAccessMode: 'SHARED' }],
      patientPortalAccount: [{ id: 'cuenta-1', workspaceId: WS, patientId: 'pat-1', email: 'p@example.test', isActive: true, accessorType: 'PATIENT', mustChangePassword: true, passwordHash: temporaryHash }],
      therapeuticTask: [{ ...child, id: 't1', title: encryptField('Tarea ficticia'), instructions: null, clinicianNotes: null, patientFeedback: null, reviewComment: null, status: 'PENDING', assignedAt: at }],
      session: [{ ...child, id: 's1', status: 'SCHEDULED', startsAt: new Date(Date.now() + 3_600_000), endsAt: new Date(Date.now() + 7_200_000), type: 'INDIVIDUAL' }],
      consentRecord: [{ ...child, id: 'c1', title: 'Consentimiento ficticio', status: 'SIGNED' }],
      invoice: [{ ...child, id: 'i1', invoiceNumber: 'COB-1', status: 'ISSUED' }],
    } as any);
    db.$queryRaw = jest.fn().mockResolvedValue([{ id: 'cuenta-1' }]); // sin espera por cuenta (portal-login-lockout)
    const jwt = new JwtService({ secret: 'secreto-ficticio-del-portal-con-mas-de-32' });
    const moduleRef = await Test.createTestingModule({
      controllers: [...new Set(portalRoutes.map((r) => r.controller))],
      providers: [{ provide: PrismaService, useValue: db }, { provide: JwtService, useValue: jwt }, { provide: PortalService, useValue: new PortalService(db, jwt) }],
    }).useMocker(() => ({})).compile();
    app = moduleRef.createNestApplication({ logger: false });
    app.setGlobalPrefix('api/v1');
    app.use(cookieParser());
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    await app.listen(0, '127.0.0.1');
    const token = await jwt.signAsync({ kind: 'patient_portal', portalAccountId: 'cuenta-1', patientId: 'pat-1', workspaceId: WS, accessorType: 'PATIENT', pwf: portalPasswordFingerprint('cuenta-1', temporaryHash) });
    cookie = `portal_access_token=${token}; csrf_token=${CSRF}`;
  });
  afterEach(() => app.close());

  const call = (route: string, body?: object) => {
    const [method, path] = route.split(' ');
    const r = (request(app.getHttpServer()) as any)[method.toLowerCase()](`/api/v1${path.replace(/:\w+/g, 'id-ficticio')}`).set('Cookie', cookie).set('x-csrf-token', CSRF);
    return body ? r.send(body) : r;
  };

  it('las rutas del portal se detectan, y solo dos admiten la contraseña temporal', () => {
    expect(portalRoutes.map((r) => r.route)).toEqual(expect.arrayContaining([...ALLOWED, 'GET /portal/export-data', 'GET /portal/messages', 'GET /portal/notifications']));
    expect(closed.length).toBeGreaterThanOrEqual(16);
  });

  it.each(closed)('%s → 403 con código estable', async (route) => {
    const res = await call(route);
    expect(res.status).toBe(403);
    expect(res.body).toEqual({ statusCode: 403, code: 'PORTAL_PASSWORD_CHANGE_REQUIRED', message: 'Cambia tu contraseña temporal para continuar' });
  });

  it('el panel solo dice que hay que cambiarla, y no lee nada del paciente', async () => {
    const res = await call('GET /portal/dashboard');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ mustChangePassword: true });
    for (const model of ['session', 'therapeuticTask', 'consentRecord', 'invoice', 'resourceShare']) expect(db[model].findMany).not.toHaveBeenCalled();
  });

  it('se puede cerrar sesión', async () => {
    expect((await call('POST /portal/auth/logout')).body).toEqual({ ok: true });
  });

  it('una contraseña actual incorrecta no abre nada', async () => {
    expect((await call('PATCH /portal/password', { currentPassword: 'Otra-Ficticia-1', newPassword: OWN })).status).toBe(400);
    expect((await call('GET /portal/export-data')).status).toBe(403);
  });

  const changeIt = () => call('PATCH /portal/password', { currentPassword: TEMPORARY, newPassword: OWN });
  /** Cookies que deja una respuesta, como las guardaría el navegador. */
  const jar = (res: any) => (res.headers['set-cookie'] as unknown as string[]).filter((c) => !/Expires=Thu, 01 Jan 1970/.test(c));
  const useCookies = (res: any) => { cookie = jar(res).map((c) => c.split(';')[0]).join('; ').replace(/(?<![\w])csrf_token=[^;]*/, `csrf_token=${CSRF}`); };
  const login = (password: string) => request(app.getHttpServer()).post('/api/v1/portal/auth/login').send({ email: 'p@example.test', password });

  it('al cambiarla, el token anterior deja de valer en todas las rutas y no se devuelve en el cuerpo', async () => {
    const res = await changeIt();
    expect(res.body).toEqual({ ok: true });
    expect(jar(res).map((c) => c.split('=')[0]).sort()).toEqual(['csrf_token', 'portal_access_token', 'portal_csrf_token']);
    for (const { route } of portalRoutes) expect({ route, status: (await call(route)).status }).toEqual({ route, status: 401 });
  });

  it('un cambio posterior también cierra las demás sesiones', async () => {
    useCookies(await changeIt());
    const other = await login(OWN);
    expect(other.status).toBeLessThan(300);
    expect((await call('PATCH /portal/password', { currentPassword: OWN, newPassword: 'TerceraFicticia1' })).status).toBe(200);
    useCookies(other);
    expect((await call('GET /portal/dashboard')).status).toBe(401);
  });

  it('un cambio rechazado no emite cookies ni cierra la sesión', async () => {
    const res = await call('PATCH /portal/password', { currentPassword: 'Otra-Ficticia-1', newPassword: OWN });
    expect(res.headers['set-cookie']).toBeUndefined();
    expect((await call('GET /portal/dashboard')).status).toBe(200);
  });

  it('el login con la temporal solo dice que hay que cambiarla; después, sin el estado del paciente', async () => {
    expect((await login(TEMPORARY)).body).toEqual({ mustChangePassword: true });
    await changeIt();
    expect((await login(OWN)).body).toEqual({ mustChangePassword: false, patient: { id: 'pat-1', firstName: 'Paciente', lastName: 'Ficticio' } });
  });

  it('al cambiarla, el navegador que lo hace pasa a ver su portal completo', async () => {
    const changed = await changeIt();
    expect(changed.status).toBe(200);
    useCookies(changed);
    const res = await call('GET /portal/dashboard');
    expect(res.body).toMatchObject({ mustChangePassword: false, accessorType: 'PATIENT', patient: { firstName: 'Paciente' } });
    expect([res.body.sessions, res.body.tasks, res.body.consents, res.body.invoices].map((rows) => rows.length)).toEqual([1, 1, 1, 1]);
    expect((await call('GET /portal/export-data')).status).toBe(200);
  });

  it('quien ya la cambió no recibe ese 403 en ninguna ruta', async () => {
    db.__store.patientPortalAccount[0].mustChangePassword = false;
    for (const { route } of portalRoutes) expect((await call(route)).body?.code).not.toBe('PORTAL_PASSWORD_CHANGE_REQUIRED');
  });
});
