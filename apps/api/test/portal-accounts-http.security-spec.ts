import 'reflect-metadata';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request = require('supertest');
import { CsrfGuard } from '../src/common/guards/csrf.guard';
import { JwtAuthGuard } from '../src/common/guards/jwt-auth.guard';
import { IntakeLinksService } from '../src/portal-signup/intake-links.service';
import { PortalAccountEmailService } from '../src/portal-signup/portal-account-email.service';
import { PortalAccountsService } from '../src/portal-signup/portal-accounts.service';
import { PortalActivationService } from '../src/portal-signup/portal-activation.service';
import { PortalSignupController, PublicPortalSignupController } from '../src/portal-signup/portal-signup.controller';
import { SignupRequestsService } from '../src/portal-signup/signup-requests.service';

/** Rutas de las cuentas del portal: cuerpos admitidos, ruta retirada y cabeceras. Datos 100 % ficticios. */
describe('Cuentas del portal: rutas HTTP', () => {
  let app: INestApplication;
  let role = 'ASSISTANT';
  const accounts = { list: jest.fn(async () => []), prepare: jest.fn(async () => ({ id: 'acc-1' })), changeEmail: jest.fn(async () => ({ id: 'acc-1' })), issueCode: jest.fn(async () => ({ purpose: 'ACTIVATE' })), disable: jest.fn(async () => ({ ok: true })) };
  const activation = { info: jest.fn(async () => ({ email: 'paciente@example.test' })), redeem: jest.fn(async () => ({ ok: true })) };
  const base = '/api/v1/patients/p1';
  const email = 'paciente@example.test';
  const post = (path: string, body: object) => request(app.getHttpServer()).post(path).send(body);

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [PortalSignupController, PublicPortalSignupController],
      providers: [
        { provide: PortalAccountsService, useValue: accounts }, { provide: PortalActivationService, useValue: activation },
        ...[IntakeLinksService, SignupRequestsService, PortalAccountEmailService].map((provide) => ({ provide, useValue: {} })),
      ],
    })
      .overrideGuard(JwtAuthGuard).useValue({ canActivate: (ctx: any) => { ctx.switchToHttp().getRequest().user = { sub: 'u1', role, workspaceId: 'ws-1' }; return true; } })
      .overrideGuard(CsrfGuard).useValue({ canActivate: () => true })
      .compile();
    app = moduleRef.createNestApplication({ logger: false });
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    await app.listen(0, '127.0.0.1');
  });
  afterAll(async () => { await app?.close(); });
  beforeEach(() => jest.clearAllMocks());

  it('preparar con contraseña, o con datos de tutor en la cuenta del paciente, se rechaza', async () => {
    for (const extra of [{ temporaryPassword: 'Temporal12345' }, { password: 'Temporal12345' }, { guardianName: 'Tutora Ficticia' }, { accessorType: 'PATIENT', guardianRelationship: 'madre' }, { accessorType: 'GUARDIAN' }, { accessorType: 'GUARDIAN', guardianName: '  ' }]) {
      await post(`${base}/portal-account`, { email, ...extra }).expect(400);
    }
    expect(accounts.prepare).not.toHaveBeenCalled();
    await post(`${base}/portal-account`, { email }).expect(201);
    await post(`${base}/portal-account`, { email, accessorType: 'GUARDIAN', guardianName: 'Tutora Ficticia' }).expect(201);
    expect(accounts.prepare).toHaveBeenCalledTimes(2);
  });

  it('pedir un código exige el correo comprobado; la respuesta no se guarda en caché', async () => {
    await post(`${base}/portal-accounts/acc-1/activation-code`, {}).expect(400);
    expect(accounts.issueCode).not.toHaveBeenCalled();
    const res = await post(`${base}/portal-accounts/acc-1/activation-code`, { email }).expect(201);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(accounts.issueCode).toHaveBeenCalledWith('ws-1', expect.objectContaining({ sub: 'u1' }), 'p1', 'acc-1', { email });
  });

  it.each(['ASSISTANT', 'OWNER', 'THERAPIST'])('la ruta anterior activation-link ya no existe para %s', async (who) => {
    role = who;
    await post(`${base}/portal-account/activation-link`, {}).expect(404);
    expect(accounts.issueCode).not.toHaveBeenCalled();
  });

  it('activation-info: no-store y no-referrer, sin campos de más', async () => {
    const token = 'A'.repeat(43);
    const res = await post('/api/v1/public/portal-signup/activation-info', { token }).expect(200);
    expect(res.headers).toMatchObject({ 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' });
    await post('/api/v1/public/portal-signup/activation-info', { token: 'corto' }).expect(400);
    await post('/api/v1/public/portal-signup/activation-info', { token, email }).expect(400);
    expect(activation.info).toHaveBeenCalledTimes(1);
  });
});
