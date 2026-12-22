import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as cookieParser from 'cookie-parser';
import * as request from 'supertest';
import { JwtAuthGuard } from '../src/common/guards/jwt-auth.guard';
import { CsrfGuard } from '../src/common/guards/csrf.guard';
import { SessionsController } from '../src/sessions/sessions.controller';
import { SessionsService } from '../src/sessions/sessions.service';
import { PatientAgendaService } from '../src/sessions/patient-agenda.service';
import { SessionPreparationService } from '../src/sessions/session-preparation.service';
import { SessionSeriesService } from '../src/sessions/session-series.service';
import { NotificationsController } from '../src/notifications/notifications.controller';
import { NotificationsService } from '../src/notifications/notifications.service';
import { PatientRemindersService } from '../src/notifications/patient-reminders.service';
import { PortalGuard } from '../src/portal/portal.guard';

/**
 * Argos (22/12/2026): las lecturas de una cita con contenido clínico o de su recordatorio nunca se
 * guardan en caché. Petición HTTP real (supertest) con los servicios simulados. Datos ficticios.
 */
const actor = { sub: 't-1', workspaceId: 'ws-1', role: 'THERAPIST', email: 't@example.test' };
class TestJwtGuard { canActivate(context: any) { context.switchToHttp().getRequest().user = actor; return true; } }

describe('Cache-Control: no-store en las lecturas de una cita (HTTP real)', () => {
  let app: INestApplication;
  const sessions = { get: jest.fn().mockResolvedValue({ id: 's-1', notes: 'NOTA-FICTICIA' }), list: jest.fn().mockResolvedValue([]) };
  const preparation = { prepare: jest.fn().mockResolvedValue({ session: { id: 's-1' } }) };
  const reminders = { sessionPreview: jest.fn().mockResolvedValue({ sessionId: 's-1', status: 'WOULD_SEND', sends: false }) };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [SessionsController, NotificationsController],
      providers: [
        { provide: SessionsService, useValue: sessions },
        { provide: PatientAgendaService, useValue: {} },
        { provide: SessionPreparationService, useValue: preparation },
        { provide: SessionSeriesService, useValue: {} },
        { provide: NotificationsService, useValue: {} },
        { provide: PatientRemindersService, useValue: reminders },
        CsrfGuard,
      ],
    }).overrideGuard(JwtAuthGuard).useClass(TestJwtGuard).overrideGuard(PortalGuard).useValue({ canActivate: () => false }).compile();
    app = moduleRef.createNestApplication();
    app.setGlobalPrefix('api/v1');
    app.use(cookieParser());
    await app.init();
  });
  afterAll(() => app.close());

  it.each(['/api/v1/sessions/s-1', '/api/v1/sessions/s-1/preparation', '/api/v1/sessions/s-1/reminder-preview'])('GET %s → no-store', async (path) => {
    const res = await request(app.getHttpServer()).get(path).expect(200);
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('cada ruta llega a su servicio (no se pisan entre controladores)', async () => {
    expect(sessions.get).toHaveBeenCalledWith('ws-1', actor, 's-1');
    expect(preparation.prepare).toHaveBeenCalledWith('ws-1', actor, 's-1');
    expect(reminders.sessionPreview).toHaveBeenCalledWith(actor, 's-1');
  });
});
