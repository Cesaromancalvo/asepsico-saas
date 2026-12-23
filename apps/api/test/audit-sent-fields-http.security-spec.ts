import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as cookieParser from 'cookie-parser';
import request = require('supertest');
import { ClinicalAccessModule } from '../src/clinical-access/clinical-access.module';
import { ClinicalProcessesModule } from '../src/clinical-processes/clinical-processes.module';
import { JwtAuthGuard } from '../src/common/guards/jwt-auth.guard';
import { DatabaseModule } from '../src/database/database.module';
import { PrismaService } from '../src/database/prisma.service';
import { NotificationsModule } from '../src/notifications/notifications.module';
import { PatientsModule } from '../src/patients/patients.module';
import { fakeClinicalDb } from './support/fake-clinical-db';

/**
 * La auditoría guarda solo los campos enviados. Por HTTP y con el ValidationPipe real, porque es quien
 * crea la instancia del DTO con todos sus campos declarados. Datos 100 % ficticios.
 */
const WS = 'ws-1';
const actor = { sub: 'ther-1', workspaceId: WS, role: 'THERAPIST', email: 'ther-1@example.test' };
const guard = { canActivate: (context: any) => { context.switchToHttp().getRequest().user = actor; return true; } };

describe('Auditoría: updatedFields solo con lo enviado (HTTP)', () => {
  let app: INestApplication;
  const row = { workspaceId: WS, patientId: 'pat-1', createdById: actor.sub, createdAt: new Date('2026-01-01'), updatedAt: new Date('2026-01-01') };
  const prisma: any = fakeClinicalDb({
    workspace: [{ id: WS, name: 'Consulta ficticia' }],
    user: [{ id: actor.sub, email: actor.email, firstName: 'Nombre', lastName: 'Ficticio' }],
    workspaceMember: [{ id: 'm-1', workspaceId: WS, userId: actor.sub, role: 'THERAPIST', isClinician: true, status: 'ACTIVE' }],
    patient: [{ id: 'pat-1', workspaceId: WS, firstName: 'Paciente', lastName: 'Ficticio', status: 'ACTIVE', deletedAt: null }],
    clinicalProcess: [{ ...row, id: 'proc-1', therapistId: actor.sub, status: 'ACTIVE', title: 'Proceso ficticio', endedAt: null, pausedAt: null }],
    clinicalHistory: [{ ...row, id: 'hist-1' }],
    therapyGoal: [{ ...row, id: 'goal-1', title: 'Objetivo ficticio', status: 'ACTIVE' }],
    therapeuticTask: [{ ...row, id: 'task-1', title: 'Tarea ficticia', status: 'PENDING' }],
    therapeuticTaskTemplate: [{ ...row, id: 'tpl-1', title: 'Plantilla ficticia', isActive: true }],
    consentRecord: [{ ...row, id: 'cons-1', type: 'DATA_PROCESSING', title: 'Consentimiento ficticio', status: 'PENDING', signedAt: null }],
    clinicalReport: [{ ...row, id: 'rep-1', type: 'PROGRESS', title: 'Informe ficticio', status: 'DRAFT', content: 'Texto ficticio' }],
    notificationPreference: [],
  } as any);

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [DatabaseModule, ClinicalAccessModule, PatientsModule, ClinicalProcessesModule, NotificationsModule] })
      .overrideProvider(PrismaService).useValue(prisma)
      .overrideGuard(JwtAuthGuard).useValue(guard)
      .compile();
    app = moduleRef.createNestApplication();
    app.use(cookieParser());
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    await app.init();
  });
  afterAll(() => app?.close());

  const patch = async (path: string, body: object) => {
    prisma.__store.auditLog.length = 0;
    const res = await request(app.getHttpServer()).patch(path).set('Cookie', 'csrf_token=token-a').set('x-csrf-token', 'token-a').send(body);
    expect({ path, status: res.status, body: res.status === 200 ? null : res.body }).toEqual({ path, status: 200, body: null });
    return prisma.__store.auditLog.find((a: any) => /_UPDATED$/.test(a.action));
  };

  it.each([
    ['CLINICAL_HISTORY_UPDATED', '/patients/pat-1/history', { riskFactors: 'Texto ficticio' }],
    ['THERAPY_GOAL_UPDATED', '/patients/pat-1/goals/goal-1', { title: 'Otro ficticio' }],
    ['THERAPEUTIC_TASK_UPDATED', '/patients/pat-1/tasks/task-1', { clinicianNotes: 'Nota ficticia' }],
    ['TASK_TEMPLATE_UPDATED', '/patients/task-templates/library/tpl-1', { category: 'Ficticia' }],
    ['CONSENT_RECORD_UPDATED', '/patients/pat-1/consents/cons-1', { notes: 'Nota ficticia' }],
    ['CLINICAL_REPORT_UPDATED', '/patients/pat-1/reports/rep-1', { content: 'Otro texto ficticio' }],
    ['CLINICAL_PROCESS_UPDATED', '/clinical-processes/proc-1', { internalNotes: 'Nota ficticia' }],
  ])('%s: editar un campo registra solo ese', async (action, path, body) => {
    const audit = await patch(path, body);
    expect(audit.action).toBe(action);
    expect(audit.metadata.updatedFields).toEqual(Object.keys(body));
  });

  it('vaciar un campo con null también se registra', async () => {
    expect((await patch('/patients/pat-1/tasks/task-1', { dueDate: null })).metadata.updatedFields).toEqual(['dueDate']);
  });

  it('preferencias de avisos: antes y después solo de lo enviado', async () => {
    prisma.notificationPreference.upsert = jest.fn(async ({ update }: any) => ({ id: 'pref-1', appointmentReminders: true, ...update }));
    const audit = await patch('/notifications/preferences', { emailEnabled: false });
    expect(audit.metadata.fields).toEqual(['emailEnabled']);
    expect(audit.metadata.after).toEqual({ emailEnabled: false });
  });
});
