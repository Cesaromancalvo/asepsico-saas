import { readFileSync, readdirSync, statSync } from 'fs';
import { join } from 'path';
import { hash } from 'bcryptjs';
import { encryptField } from '../src/common/crypto/field-encryption';
import { ExportsService } from '../src/exports/exports.service';
import { PortalService } from '../src/portal/portal.service';
import { MemberRemovalService } from '../src/workspace-members/member-removal.service';
import { fakeClinicalDb } from './support/fake-clinical-db';

/**
 * Notas internas de un profesional anterior (ClinicalProcessPrivateNote, historia B). Decisión de
 * Argos: hoy no tienen NINGUNA vía de lectura. Ninguna exportación (workspace, paciente, THERAPIST,
 * portal) incluye su contenido, su texto cifrado ni su recuento.
 * Su devolución depende de la futura exportación clínica completa H1. Datos 100 % ficticios.
 */

const WS = 'ws-1';
const WS2 = 'ws-2';
const PASSWORD = 'contrasena-ficticia-123';
const FUTURE = new Date(Date.now() + 7 * 86_400_000);
const OLD_SUMMARY = 'Resumen interno ficticio del profesional anterior';
const OLD_NOTE = 'Nota interna ficticia del profesional anterior';
const actor = (sub: string, role: string, workspaceId = WS) => ({ sub, workspaceId, role, email: `${sub}@example.test` }) as any;

async function setup() {
  const passwordHash = await hash(PASSWORD, 4);
  const prisma = fakeClinicalDb({
    workspace: [{ id: WS, name: 'Consulta ficticia', createdAt: new Date(), updatedAt: new Date() }, { id: WS2, name: 'Otra consulta ficticia' }],
    user: ['owner-1', 'ther-1', 'ther-2', 'owner-x'].map((id) => ({ id, email: `${id}@example.test`, passwordHash, firstName: 'Nombre', lastName: 'Ficticio' })),
    workspaceMember: [
      { id: 'm-owner', workspaceId: WS, userId: 'owner-1', role: 'OWNER', isClinician: false, createdAt: new Date('2026-01-01') },
      { id: 'm-ther1', workspaceId: WS, userId: 'ther-1', role: 'THERAPIST', isClinician: true, createdAt: new Date('2026-01-02') },
      { id: 'm-ther2', workspaceId: WS, userId: 'ther-2', role: 'THERAPIST', isClinician: true, createdAt: new Date('2026-01-03') },
      { id: 'm-ws2', workspaceId: WS2, userId: 'owner-x', role: 'OWNER', isClinician: false, createdAt: new Date('2026-01-04') },
    ],
    patient: [{ id: 'pat-1', workspaceId: WS, firstName: 'Paciente', lastName: 'Uno', status: 'ACTIVE', deletedAt: null }],
    clinicalProcess: [{ id: 'p-active', workspaceId: WS, patientId: 'pat-1', therapistId: 'ther-1', status: 'ACTIVE', title: 'Proceso ficticio', internalNotes: encryptField(OLD_NOTE), startedAt: new Date() }],
    session: [{ id: 's-1', workspaceId: WS, patientId: 'pat-1', therapistId: 'ther-1', clinicalProcessId: 'p-active', status: 'SCHEDULED', startsAt: FUTURE, endsAt: new Date(FUTURE.getTime() + 3_000_000), internalSummary: encryptField(OLD_SUMMARY) }],
    patientPortalAccount: [{ id: 'acc-1', workspaceId: WS, patientId: 'pat-1', isActive: true }],
    therapeuticResource: [], invoice: [], conversation: [], consentRecord: [],
  } as any);
  await new MemberRemovalService(prisma).remove(WS, actor('owner-1', 'OWNER'), 'ther-1', { reassignToUserId: 'ther-2' });
  const cipher = prisma.__store.clinicalProcessPrivateNote[0].notes as string;
  return { prisma, cipher };
}

/** Ni el texto en claro ni el cifrado de la nota archivada. */
function expectNoNote(value: unknown, cipher: string) {
  const json = JSON.stringify(value);
  expect(json).not.toContain(OLD_NOTE);
  expect(json).not.toContain(cipher);
  expect(json).not.toContain(OLD_SUMMARY);
  expect(json).not.toMatch(/enc:v[12]:/);
}

describe('Las notas internas archivadas no salen en ninguna exportación', () => {
  it('exportación del workspace (OWNER): ni el contenido de las notas archivadas ni su recuento', async () => {
    const { prisma, cipher } = await setup();
    const out: any = await new ExportsService(prisma).exportWorkspace(actor('owner-1', 'OWNER'), PASSWORD);
    expect(Object.keys(out.inventory).sort()).toEqual(['conversations', 'invoices', 'resources', 'sessions']);
    expect(out).not.toHaveProperty('clinicalProcessInternalNotes');
    expectNoNote(out, cipher);
    expect(JSON.stringify(out)).not.toMatch(/PRIVATE_NOTES_ARCHIVED|PrivateNote|privateNote/);
    expect(prisma.clinicalProcessPrivateNote.findMany).not.toHaveBeenCalled();
    // En la BD la auditoría sigue completa.
    expect(prisma.__store.auditLog.some((a: any) => a.action === 'CLINICAL_PROCESS_PRIVATE_NOTES_ARCHIVED')).toBe(true);
  });

  it('exportación del workspace: su registro de actividad no distingue las citas con notas', async () => {
    const { prisma } = await setup();
    prisma.__store.auditLog.push(
      { id: 'a-notes', workspaceId: WS, action: 'SESSION_NOTES_UPDATED', entityType: 'Session', entityId: 's-1', metadata: { notesUpdated: true, internalSummaryUpdated: true }, createdAt: new Date() },
      { id: 'a-moved', workspaceId: WS, action: 'SESSION_RESCHEDULED', entityType: 'Session', entityId: 's-1', metadata: { source: 'AGENDA', notesUpdated: true }, createdAt: new Date() },
      { id: 'a-old', workspaceId: WS, action: 'MEMBER_WORK_REASSIGNED', entityType: 'WorkspaceMember', entityId: 'm-x', metadata: { processes: 1, keptSessionIdsWithPrivateNotes: ['s-1'] }, createdAt: new Date() },
    );
    const out: any = await new ExportsService(prisma).exportWorkspace(actor('owner-1', 'OWNER'), PASSWORD);
    expect(JSON.stringify(out)).not.toMatch(/SESSION_NOTES_UPDATED|SESSION_PRIVATE_NOTES_ARCHIVED|SessionPrivateNote|notesUpdated|internalSummary|keptSessionIds/);
    expect(out.recentAuditLogs.find((a: any) => a.id === 'a-moved').metadata).toEqual({ source: 'AGENDA' });
    expect(out.recentAuditLogs.map((a: any) => a.action)).toEqual(expect.arrayContaining(['MEMBER_REMOVED', 'MEMBER_WORK_REASSIGNED']));
    // En la BD la auditoría sigue completa.
    expect(prisma.__store.auditLog.some((a: any) => a.action === 'SESSION_PRIVATE_NOTES_ARCHIVED')).toBe(true);
  });

  it('exportación del workspace desde otro espacio: nada de este', async () => {
    const { prisma, cipher } = await setup();
    const out: any = await new ExportsService(prisma).exportWorkspace(actor('owner-x', 'OWNER', WS2), PASSWORD);
    expectNoNote(out, cipher);
  });

  it('exportación del paciente hecha por el THERAPIST destino: nada', async () => {
    const { prisma, cipher } = await setup();
    const out: any = await new ExportsService(prisma).exportPatient(actor('ther-2', 'THERAPIST'), 'pat-1', PASSWORD);
    expect(out.exportType).toBe('PATIENT_CLINICAL_RECORD');
    expectNoNote(out, cipher);
  });

  it('exportación del portal (paciente o tutor): nada', async () => {
    const { prisma, cipher } = await setup();
    const out = await new PortalService(prisma, {} as any).exportData({ portalAccountId: 'acc-1', patientId: 'pat-1', workspaceId: WS, accessorType: 'PATIENT' });
    expectNoNote(out, cipher);
  });

  it('ningún código de la API lee filas de ClinicalProcessPrivateNote ni de SessionPrivateNote: solo la escritura del archivo', () => {
    const root = join(__dirname, '..', 'src');
    const files: string[] = [];
    const walk = (dir: string) => readdirSync(dir).forEach((name) => {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (path.endsWith('.ts')) files.push(path);
    });
    walk(root);
    const readers = files.filter((f) => /(clinicalProcess|session)PrivateNote\.(findMany|findFirst|findUnique|findFirstOrThrow|findUniqueOrThrow|count|aggregate|groupBy)/.test(readFileSync(f, 'utf8')));
    expect(readers).toEqual([]);
    // Las únicas escrituras: la creación en la reasignación, que solo devuelve el id.
    const removal = readFileSync(join(root, 'workspace-members', 'member-removal.service.ts'), 'utf8');
    expect(removal).toMatch(/clinicalProcessPrivateNote\.create\(\{[\s\S]*?select: \{ id: true \}/);
    const sessionNotes = readFileSync(join(root, 'workspace-members', 'session-private-notes.util.ts'), 'utf8');
    expect(sessionNotes).toMatch(/sessionPrivateNote\.create\(\{[\s\S]*?select: \{ id: true \}/);
  });
});
