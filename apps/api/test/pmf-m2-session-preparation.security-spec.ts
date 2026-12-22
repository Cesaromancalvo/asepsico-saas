import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { ClinicalAccessService } from '../src/clinical-access/clinical-access.service';
import { encryptAssessmentResult, encryptJsonField } from '../src/common/crypto/clinical-crypto';
import { encryptField } from '../src/common/crypto/field-encryption';
import { PREPARATION_EXCERPT_LENGTH, SessionPreparationService } from '../src/sessions/session-preparation.service';
import { SESSION_LIST_SELECT, SESSION_SUMMARY_SELECT } from '../src/sessions/session-view.util';
import { fakeClinicalDb } from './support/fake-clinical-db';

/**
 * M2 · «Preparar la sesión» (PMF, 21/12/2026). Contenido clínico, sin IA:
 *  - solo un profesional con proceso ACTIVO con el paciente (o, en solo lectura y solo lo suyo,
 *    la autora de un proceso en pausa o cerrado); ASSISTANT y OWNER/ADMIN sin relación: 403 auditado;
 *  - las notas internas (resumen interno de la sesión, notas internas del proceso) solo de su autora;
 *  - nada de otro espacio; nunca instrucciones, respuestas, interpretación ni notas de escalas.
 * Datos 100 % ficticios.
 */

const WS = 'ws-1';
const WS2 = 'ws-2';
const DAY = 24 * 60 * 60_000;
const at = (days: number) => new Date(Date.now() + days * DAY);
const enc = (text: string) => encryptField(text)!;
const LONG_NOTE = `MARK-NOTE-A ${'x'.repeat(PREPARATION_EXCERPT_LENGTH)}`;

const FORBIDDEN_EVERYWHERE = ['MARK-INSTRUCTIONS', 'MARK-FEEDBACK', 'MARK-CLIN-NOTES', 'MARK-INTERPRETATION', 'MARK-REASON', 'MARK-OTHER-TENANT', 'MARK-MESSAGE-BODY'];

type Role = 'OWNER' | 'ADMIN' | 'THERAPIST' | 'ASSISTANT';
const actor = (sub: string, role: Role, workspaceId = WS) => ({ sub, role, workspaceId, email: `${sub}@example.test` }) as any;

function setup() {
  const member = (userId: string, role: Role, isClinician: boolean, workspaceId = WS) => ({ id: `m-${userId}`, workspaceId, userId, role, isClinician });
  const proc = (id: string, therapistId: string, status: string, marker: string, extra: Record<string, unknown> = {}) => ({
    id, workspaceId: WS, patientId: 'p-1', therapistId, status, title: `TITLE-${marker}`, consultationReason: enc('MARK-REASON'),
    goals: enc(`MARK-GOALS-${marker}`), internalNotes: enc(`MARK-INTERNAL-${marker}`), modality: 'ONLINE', frequency: 'Semanal',
    startedAt: at(-90), endedAt: null, pausedAt: null, createdAt: at(-90), updatedAt: at(-1), ...extra,
  });
  const ses = (id: string, therapistId: string, processId: string, startsAt: Date, extra: Record<string, unknown> = {}) => ({
    id, workspaceId: WS, patientId: 'p-1', therapistId, clinicalProcessId: processId, startsAt, endsAt: new Date(startsAt.getTime() + 50 * 60_000),
    status: 'SCHEDULED', type: 'INDIVIDUAL', location: null, videoCallUrl: null, notes: null, internalSummary: null, ...extra,
  });
  const task = (id: string, status: string, submittedAt: Date | null, marker: string) => ({
    id, patientId: 'p-1', title: enc(`TASK-${marker}`), instructions: enc('MARK-INSTRUCTIONS'), patientFeedback: enc('MARK-FEEDBACK'),
    clinicianNotes: enc('MARK-CLIN-NOTES'), status, submittedAt, reviewedAt: null,
  });
  const assessment = (id: string, scaleCode: string, totalScore: number, daysAgo: number) => ({
    id, patientId: 'p-1', scaleCode, scaleName: `Escala ${scaleCode}`, answers: encryptJsonField([1, 2]), administeredAt: at(-daysAgo),
    result: encryptAssessmentResult({ totalScore, severity: 'leve', riskFlag: false }), interpretation: enc('MARK-INTERPRETATION'), clinicalNotes: enc('MARK-CLIN-NOTES'),
  });
  const prisma = fakeClinicalDb({
    workspaceMember: [
      member('t-a', 'THERAPIST', true), member('t-b', 'THERAPIST', true), member('t-paused', 'THERAPIST', true),
      member('owner', 'OWNER', false), member('owner-clin', 'OWNER', true), member('admin', 'ADMIN', false),
      member('assistant', 'ASSISTANT', false), member('t-ws2', 'THERAPIST', true, WS2),
    ],
    patient: [
      { id: 'p-1', workspaceId: WS, firstName: 'Paciente', lastName: 'Ficticio', status: 'ACTIVE', deletedAt: null, blockedAt: null },
      { id: 'p-ws2', workspaceId: WS2, firstName: 'Ajena', lastName: 'Ficticia', status: 'ACTIVE', deletedAt: null, blockedAt: null },
    ],
    clinicalProcess: [
      proc('proc-a', 't-a', 'ACTIVE', 'A'),
      proc('proc-b', 't-b', 'ACTIVE', 'B'),
      proc('proc-p', 't-paused', 'PAUSED', 'P', { pausedAt: at(-5) }),
      { ...proc('proc-ws2', 't-ws2', 'ACTIVE', 'WS2'), workspaceId: WS2, patientId: 'p-ws2', goals: enc('MARK-OTHER-TENANT') },
    ],
    session: [
      ses('s-a-old', 't-a', 'proc-a', at(-14), { status: 'COMPLETED', notes: enc('MARK-NOTE-A-OLD') }),
      ses('s-a-last', 't-a', 'proc-a', at(-7), { status: 'COMPLETED', notes: enc(LONG_NOTE), internalSummary: enc('MARK-SUMMARY-A') }),
      ses('s-b-last', 't-b', 'proc-b', at(-3), { status: 'COMPLETED', notes: enc('MARK-NOTE-B'), internalSummary: enc('MARK-SUMMARY-B') }),
      ses('s-p-last', 't-paused', 'proc-p', at(-10), { status: 'COMPLETED', notes: enc('MARK-NOTE-P'), internalSummary: enc('MARK-SUMMARY-P') }),
      ses('s-a-next', 't-a', 'proc-a', at(2)),
      ses('s-b-next', 't-b', 'proc-b', at(3)),
      ses('s-p-next', 't-paused', 'proc-p', at(4)),
      { ...ses('s-ws2', 't-ws2', 'proc-ws2', at(2)), workspaceId: WS2, patientId: 'p-ws2', notes: enc('MARK-OTHER-TENANT') },
    ],
    therapyGoal: [
      { id: 'g-active', patientId: 'p-1', title: enc('GOAL-ACTIVE'), description: enc('MARK-GOAL-DESCRIPTION'), status: 'ACTIVE', priority: 1, targetDate: null },
      { id: 'g-done', patientId: 'p-1', title: enc('GOAL-DONE'), status: 'ACHIEVED', priority: 2, targetDate: null },
      { id: 'g-ws2', patientId: 'p-ws2', title: enc('MARK-OTHER-TENANT'), status: 'ACTIVE', priority: 1, targetDate: null },
    ],
    therapeuticTask: [
      task('t-recent', 'COMPLETED', at(-2), 'RECENT'),
      task('t-pending-review', 'SUBMITTED', at(-30), 'PENDING-REVIEW'),
      task('t-old', 'COMPLETED', at(-30), 'OLD'),
      task('t-not-submitted', 'PENDING', null, 'NOT-SUBMITTED'),
      { ...task('t-ws2', 'SUBMITTED', at(-1), 'WS2'), patientId: 'p-ws2', title: enc('MARK-OTHER-TENANT') },
    ],
    clinicalAssessment: [
      assessment('a-gad-old', 'GAD7', 12, 40), assessment('a-gad-new', 'GAD7', 7, 6), assessment('a-who', 'WHO5', 15, 20),
      { ...assessment('a-ws2', 'GAD7', 20, 1), patientId: 'p-ws2', scaleName: 'MARK-OTHER-TENANT' },
    ],
    conversation: [{ id: 'c-1', workspaceId: WS, patientId: 'p-1' }, { id: 'c-ws2', workspaceId: WS2, patientId: 'p-ws2' }],
    message: [
      { id: 'm1', conversationId: 'c-1', senderType: 'PATIENT', body: enc('MARK-MESSAGE-BODY'), readByProfessionalAt: null, createdAt: at(-1) },
      { id: 'm2', conversationId: 'c-1', senderType: 'PATIENT', body: enc('MARK-MESSAGE-BODY'), readByProfessionalAt: null, createdAt: at(-2) },
      { id: 'm3', conversationId: 'c-1', senderType: 'PATIENT', body: enc('MARK-MESSAGE-BODY'), readByProfessionalAt: at(-3), createdAt: at(-3) },
      { id: 'm4', conversationId: 'c-1', senderType: 'PROFESSIONAL', body: enc('MARK-MESSAGE-BODY'), readByProfessionalAt: null, createdAt: at(-1) },
      { id: 'm-ws2', conversationId: 'c-ws2', senderType: 'PATIENT', body: enc('MARK-OTHER-TENANT'), readByProfessionalAt: null, createdAt: at(-1) },
    ],
  });
  const service = new SessionPreparationService(prisma, new ClinicalAccessService(prisma));
  const audits = (action: string) => prisma.__store.auditLog.filter((a: any) => a.action === action);
  return { prisma, service, audits };
}

const json = (value: unknown) => JSON.stringify(value);

describe('M2 · «Preparar la sesión»: profesional con proceso ACTIVO', () => {
  it('ve su última nota, su proceso, objetivos, tareas entregadas, escalas y mensajes sin leer', async () => {
    const { service, audits } = setup();
    const view = await service.prepare(WS, actor('t-a', 'THERAPIST'), 's-a-next');
    expect(view.level).toBe('TREATING');
    expect(view.readOnly).toBe(false);
    expect(view.since).toBe(new Date(view.lastNote!.startsAt).toISOString());
    expect(view.lastNote).toMatchObject({ sessionId: 's-a-last', truncated: true, internalSummary: 'MARK-SUMMARY-A' });
    expect(view.lastNote!.excerpt).toHaveLength(PREPARATION_EXCERPT_LENGTH);
    expect(view.process).toEqual({ id: 'proc-a', title: 'TITLE-A', status: 'ACTIVE', goals: 'MARK-GOALS-A', internalNotes: 'MARK-INTERNAL-A' });
    expect(view.therapyGoals!.map((g: any) => g.title)).toEqual(['GOAL-ACTIVE']);
    expect(view.tasks!.map((t: any) => t.id).sort()).toEqual(['t-pending-review', 't-recent']);
    expect(view.tasks![0]).not.toHaveProperty('instructions');
    const gad = view.scales!.find((s: any) => s.scaleCode === 'GAD7');
    expect(gad).toMatchObject({ totalScore: 7, previousTotalScore: 12, riskFlag: false });
    expect(view.scales).toHaveLength(2);
    expect(view.unreadMessages).toBe(2);
    expect(view.session.patient).toEqual({ id: 'p-1', firstName: 'Paciente', lastName: 'Ficticio' });
    const out = json(view);
    for (const marker of [...FORBIDDEN_EVERYWHERE, 'MARK-NOTE-B', 'MARK-SUMMARY-B', 'MARK-INTERNAL-B', 'MARK-NOTE-P', 'MARK-GOAL-DESCRIPTION', 'MARK-NOTE-A-OLD']) {
      expect(out).not.toContain(marker);
    }
    expect(audits('SESSION_PREPARATION_VIEWED')).toEqual([
      expect.objectContaining({ workspaceId: WS, actorId: 't-a', entityId: 's-a-next', metadata: { patientId: 'p-1', level: 'TREATING' } }),
    ]);
  });

  it('una co-terapeuta que también trata ve SU nota y SU proceso, nunca las notas internas de la otra', async () => {
    const { service } = setup();
    const view = await service.prepare(WS, actor('t-b', 'THERAPIST'), 's-a-next');
    expect(view.lastNote).toMatchObject({ sessionId: 's-b-last', internalSummary: 'MARK-SUMMARY-B' });
    expect(view.process).toMatchObject({ id: 'proc-b', internalNotes: 'MARK-INTERNAL-B' });
    const out = json(view);
    for (const marker of ['MARK-NOTE-A', 'MARK-SUMMARY-A', 'MARK-INTERNAL-A', 'MARK-GOALS-A']) expect(out).not.toContain(marker);
  });
});

describe('M2 · proceso en pausa o cerrado: solo lectura y solo lo suyo', () => {
  it('la autora ve su nota y su proceso; nada del paciente que no sea suyo', async () => {
    const { service } = setup();
    const view = await service.prepare(WS, actor('t-paused', 'THERAPIST'), 's-p-next');
    expect(view).toMatchObject({ level: 'FORMER_AUTHOR', readOnly: true, therapyGoals: null, tasks: null, scales: null, unreadMessages: null });
    expect(view.lastNote).toMatchObject({ sessionId: 's-p-last', internalSummary: 'MARK-SUMMARY-P' });
    expect(view.process).toMatchObject({ id: 'proc-p', status: 'PAUSED' });
    const out = json(view);
    for (const marker of ['GOAL-ACTIVE', 'TASK-', 'MARK-NOTE-A', 'MARK-NOTE-B', 'MARK-INTERNAL-A', 'MARK-INTERNAL-B']) expect(out).not.toContain(marker);
  });

  it('no puede preparar la cita de otra profesional (403 auditado)', async () => {
    const { service, audits } = setup();
    await expect(service.prepare(WS, actor('t-paused', 'THERAPIST'), 's-a-next')).rejects.toBeInstanceOf(ForbiddenException);
    expect(audits('CLINICAL_ACCESS_DENIED')[0].metadata).toMatchObject({ resource: 'session-preparation', reason: 'NOT_AUTHOR' });
  });
});

describe('M2 · sin relación asistencial: 403 auditado, nada de contenido', () => {
  it('ASSISTANT: 403 sin leer siquiera la cita', async () => {
    const { prisma, service, audits } = setup();
    await expect(service.prepare(WS, actor('assistant', 'ASSISTANT'), 's-a-next')).rejects.toBeInstanceOf(ForbiddenException);
    expect(prisma.session.findFirst).not.toHaveBeenCalled();
    expect(audits('CLINICAL_ACCESS_DENIED')[0].metadata).toMatchObject({ resource: 'session-preparation', reason: 'ROLE' });
  });

  it('ASSISTANT en la BD con token de THERAPIST: 403', async () => {
    const { service } = setup();
    await expect(service.prepare(WS, actor('assistant', 'THERAPIST'), 's-a-next')).rejects.toBeInstanceOf(ForbiddenException);
  });

  it.each([
    ['owner', 'OWNER', 'NOT_CLINICIAN'],
    ['admin', 'ADMIN', 'NOT_CLINICIAN'],
    ['owner-clin', 'OWNER', 'NO_PROCESS'],
  ] as const)('%s (%s) sin proceso con el paciente → 403 (%s)', async (sub, role, reason) => {
    const { service, audits } = setup();
    await expect(service.prepare(WS, actor(sub, role), 's-a-next')).rejects.toBeInstanceOf(ForbiddenException);
    expect(audits('CLINICAL_ACCESS_DENIED')[0].metadata).toMatchObject({ resource: 'session-preparation', reason });
    expect(audits('SESSION_PREPARATION_VIEWED')).toHaveLength(0);
  });

  it('una cita de otro espacio → 404, también para quien trata allí', async () => {
    const { service } = setup();
    await expect(service.prepare(WS, actor('t-a', 'THERAPIST'), 's-ws2')).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.prepare(WS2, actor('t-ws2', 'THERAPIST', WS2), 's-a-next')).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('M2 · no aparece en la agenda ni en listados', () => {
  it('los selects de agenda siguen sin notas ni resumen interno', () => {
    for (const select of [SESSION_SUMMARY_SELECT, SESSION_LIST_SELECT]) {
      expect(select).not.toHaveProperty('notes');
      expect(select).not.toHaveProperty('internalSummary');
    }
  });
});

describe('M2 · sin caché (22/12)', () => {
  it('GET /sessions/:id/preparation responde Cache-Control: no-store', () => {
    const { HEADERS_METADATA } = require('@nestjs/common/constants');
    const { SessionsController } = require('../src/sessions/sessions.controller');
    expect(Reflect.getMetadata(HEADERS_METADATA, SessionsController.prototype.prepare)).toEqual([{ name: 'Cache-Control', value: 'no-store' }]);
  });
});
