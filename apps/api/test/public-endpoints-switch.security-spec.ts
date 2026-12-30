import { INestApplication, ValidationPipe } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import request = require('supertest');
import { buildCorsDelegate } from '../src/config/cors';
import { applyPublicEndpointSwitches, portalActivationEnabled, portalSignupEnabled, waitlistEnabled } from '../src/config/public-endpoints';
import { PORTAL_SIGNUP_PUBLIC_PATH } from '../src/portal-signup/portal-signup.config';
import { PublicPortalSignupController } from '../src/portal-signup/portal-signup.controller';
import { PortalActivationService } from '../src/portal-signup/portal-activation.service';
import { SignupRequestsService } from '../src/portal-signup/signup-requests.service';
import { waitlistBodyParser } from '../src/waitlist/waitlist-body.middleware';
import { WAITLIST_PATH } from '../src/waitlist/waitlist.config';
import { WaitlistController } from '../src/waitlist/waitlist.controller';
import { WaitlistOriginGuard } from '../src/waitlist/waitlist-origin.guard';
import { WaitlistService } from '../src/waitlist/waitlist.service';
import { issueFormToken } from '../src/waitlist/waitlist-crypto';

/**
 * Interruptores WAITLIST_ENABLED, PORTAL_SIGNUP_ENABLED y PORTAL_ACTIVATION_ENABLED. Se montan los controladores públicos reales
 * con la configuración de main.ts; los servicios (lo único que escribe en la BD) solo cuentan llamadas.
 * Datos ficticios.
 */
const TOKEN = 'a'.repeat(43);
const waitlistBody = () => ({
  name: 'Profesional Ficticia', email: 'ficticia@example.com', situation: 'SELF_EMPLOYED', privacyAccepted: true,
  privacyPolicyVersion: 'lista-espera-v8', formToken: issueFormToken(Date.now() - 10_000),
});
const ROUTES: Array<[string, 'get' | 'post', string, () => object | undefined]> = [
  ['WAITLIST_ENABLED', 'get', `${WAITLIST_PATH}/form-token`, () => undefined],
  ['WAITLIST_ENABLED', 'post', WAITLIST_PATH, waitlistBody],
  ['PORTAL_SIGNUP_ENABLED', 'post', `${PORTAL_SIGNUP_PUBLIC_PATH}/requests`, () => ({})],
  ['PORTAL_ACTIVATION_ENABLED', 'post', `${PORTAL_SIGNUP_PUBLIC_PATH}/activation-info`, () => ({ token: TOKEN })],
  ['PORTAL_ACTIVATION_ENABLED', 'post', `${PORTAL_SIGNUP_PUBLIC_PATH}/activate`, () => ({ token: TOKEN })],
];

const calls = jest.fn();
const waitlist = { formToken: () => (calls(), { formToken: 'x' }), submit: async () => (calls(), { ok: true }) };
const requests = { submit: async () => (calls(), { ok: true }) };
const activation = { info: async () => (calls(), { ok: true }), redeem: async () => (calls(), { ok: true }) };

const apps: INestApplication[] = [];
async function build(env: NodeJS.ProcessEnv) {
  const moduleRef = await Test.createTestingModule({
    imports: [ThrottlerModule.forRoot([{ ttl: 60_000, limit: 100 }])],
    controllers: [WaitlistController, PublicPortalSignupController],
    providers: [
      WaitlistOriginGuard,
      { provide: WaitlistService, useValue: waitlist },
      { provide: SignupRequestsService, useValue: requests },
      { provide: PortalActivationService, useValue: activation },
      { provide: APP_GUARD, useClass: ThrottlerGuard },
    ],
  }).compile();
  const app = moduleRef.createNestApplication();
  app.setGlobalPrefix('api/v1');
  applyPublicEndpointSwitches(app, env);
  app.enableCors(buildCorsDelegate(env));
  app.use(WAITLIST_PATH, waitlistBodyParser());
  app.use(PORTAL_SIGNUP_PUBLIC_PATH, waitlistBodyParser());
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
  await app.init();
  apps.push(app);
  return app;
}
const send = (app: INestApplication, method: 'get' | 'post', path: string, body?: object) => {
  const req = request(app.getHttpServer())[method](path).set('Origin', 'https://asepsico.es');
  return body ? req.send(body) : req;
};

beforeEach(() => calls.mockClear());
afterEach(async () => { while (apps.length) await apps.pop()!.close(); });

describe('interruptores: solo "true" exacto enciende', () => {
  it.each([undefined, '', 'false', '1', 'TRUE', 'True', 'yes', ' true', 'true '])('%j → apagado', (value) => {
    const env = value === undefined ? {} : { WAITLIST_ENABLED: value, PORTAL_SIGNUP_ENABLED: value, PORTAL_ACTIVATION_ENABLED: value };
    expect([waitlistEnabled(env as any), portalSignupEnabled(env as any), portalActivationEnabled(env as any)]).toEqual([false, false, false]);
  });

  it.each(['WAITLIST_ENABLED', 'PORTAL_SIGNUP_ENABLED', 'PORTAL_ACTIVATION_ENABLED'])('%s="true" enciende solo el suyo', (name) => {
    const env = { [name]: 'true' } as any;
    expect({ WAITLIST_ENABLED: waitlistEnabled(env), PORTAL_SIGNUP_ENABLED: portalSignupEnabled(env), PORTAL_ACTIVATION_ENABLED: portalActivationEnabled(env) })
      .toEqual({ WAITLIST_ENABLED: false, PORTAL_SIGNUP_ENABLED: false, PORTAL_ACTIVATION_ENABLED: false, [name]: true });
  });
});

describe('rutas públicas con los interruptores apagados', () => {
  it.each(ROUTES)('%s: %s %s → 404 como una ruta inexistente, sin llegar a ningún servicio', async (_name, method, path, body) => {
    const app = await build({} as any);
    for (const url of [path, `${path}/`, path.toUpperCase().replace('/API/V1', '/api/v1'), `${path}?x=1`]) {
      const res = await send(app, method, url, body());
      expect([url, res.status]).toEqual([url, 404]);
      expect(res.body).toEqual({ message: `Cannot ${method.toUpperCase()} ${url}`, error: 'Not Found', statusCode: 404 });
      expect(res.headers['access-control-allow-origin']).toBeUndefined();
    }
    const unknown = await send(app, method, '/api/v1/public/no-existe', body());
    expect(unknown.body).toEqual({ message: `Cannot ${method.toUpperCase()} /api/v1/public/no-existe`, error: 'Not Found', statusCode: 404 });
    expect(calls).not.toHaveBeenCalled();
  });

  it('un cuerpo mal formado, otro tipo de contenido y OPTIONS también dan 404', async () => {
    const app = await build({} as any);
    for (const path of [WAITLIST_PATH, `${PORTAL_SIGNUP_PUBLIC_PATH}/requests`]) {
      await request(app.getHttpServer()).post(path).set('Content-Type', 'application/json').send('{mal').expect(404);
      await request(app.getHttpServer()).post(path).set('Content-Type', 'text/plain').send('x').expect(404);
      await request(app.getHttpServer()).options(path).set('Origin', 'https://asepsico.es').set('Access-Control-Request-Method', 'POST').expect(404);
    }
    expect(calls).not.toHaveBeenCalled();
  });
});

describe('rutas públicas con un interruptor encendido', () => {
  it.each(ROUTES)('%s=true abre %s %s y deja cerradas las de los otros interruptores', async (name, method, path, body) => {
    const app = await build({ [name]: 'true' } as any);
    expect((await send(app, method, path, body())).status).not.toBe(404);
    calls.mockClear();
    for (const [other, m, url, otherBody] of ROUTES.filter(([n]) => n !== name)) {
      for (const variant of [url, `${url}/`, url.replace(/[^/]+$/, (last) => last.toUpperCase())]) {
        expect([other, variant, (await send(app, m, variant, otherBody())).status]).toEqual([other, variant, 404]);
      }
    }
    expect(calls).not.toHaveBeenCalled();
  });

  it('lista de espera encendida: la petición llega al servicio y conserva su CORS', async () => {
    const app = await build({ WAITLIST_ENABLED: 'true' } as any);
    const res = await send(app, 'get', `${WAITLIST_PATH}/form-token`);
    expect(res.status).toBe(200);
    expect(res.headers['access-control-allow-origin']).toBe('https://asepsico.es');
    expect(calls).toHaveBeenCalledTimes(1);
  });
});

describe('arranque (main.ts)', () => {
  const main = readFileSync(join(__dirname, '..', 'src', 'main.ts'), 'utf8');

  it('aplica los interruptores antes de CORS y de los parsers', () => {
    const at = main.indexOf('applyPublicEndpointSwitches(app)');
    expect(at).toBeGreaterThan(0);
    expect(at).toBeLessThan(main.indexOf('app.enableCors('));
    expect(at).toBeLessThan(main.indexOf('app.use(WAITLIST_PATH'));
  });

  it('solo exige la configuración de la lista de espera (WAITLIST_SECRET) si está encendida', () => {
    expect(main).toMatch(/if \(waitlistEnabled\(\)\) assertWaitlistConfig\(\);/);
    expect(main.match(/assertWaitlistConfig\(\)/g)).toHaveLength(1);
  });

  it('.env.example: apagados', () => {
    const example = readFileSync(join(__dirname, '..', '..', '..', '.env.example'), 'utf8');
    for (const name of ['WAITLIST_ENABLED', 'PORTAL_SIGNUP_ENABLED', 'PORTAL_ACTIVATION_ENABLED', 'API_DOCS_ENABLED']) expect(example).toMatch(new RegExp(`^${name}=false$`, 'm'));
  });
});
