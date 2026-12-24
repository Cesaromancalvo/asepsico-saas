import { PortalService } from '../src/portal/portal.service';
import { encryptField } from '../src/common/crypto/field-encryption';
import { fakeClinicalDb } from './support/fake-clinical-db';

/**
 * Lo que el portal entrega de las tareas: nada que el profesional no haya llegado a asignar. Vale para
 * la descarga de datos y para el panel. Datos 100 % ficticios, sin base de datos.
 */
const WS = 'ws-1';
const portal = { portalAccountId: 'cuenta-1', patientId: 'pat-1', workspaceId: WS, accessorType: 'PATIENT' };
const at = new Date('2026-01-10');

const task = (title: string, status: string, assignedAt: Date | null) => ({
  id: title, workspaceId: WS, patientId: 'pat-1', title: encryptField(title), instructions: encryptField('Texto ficticio'), clinicianNotes: null,
  patientFeedback: null, reviewComment: null, status, assignedAt, dueDate: null, submittedAt: null, completedAt: null, createdAt: at, updatedAt: at,
});

const setup = () => {
  const prisma: any = fakeClinicalDb({
    workspace: [{ id: WS, name: 'Consulta ficticia' }],
    patient: [{ id: 'pat-1', workspaceId: WS, firstName: 'Paciente', lastName: 'Ficticio', status: 'ACTIVE', deletedAt: null, portalAccessMode: 'SHARED' }],
    patientPortalAccount: [{ id: 'cuenta-1', workspaceId: WS, patientId: 'pat-1', isActive: true, accessorType: 'PATIENT', mustChangePassword: false }],
    therapeuticTask: [
      task('Borrador', 'DRAFT', null), task('Borrador cancelado', 'CANCELLED', null),
      task('Asignada', 'PENDING', at), task('Entregada', 'SUBMITTED', at), task('Completada', 'COMPLETED', at), task('Asignada y cancelada', 'CANCELLED', at),
    ],
    clinicalAssessment: [], consentRecord: [], invoice: [], session: [], resourceShare: [],
  } as any);
  return new PortalService(prisma, {} as any);
};

describe('Portal: tareas que no se han asignado', () => {
  it('la descarga no incluye borradores ni borradores cancelados; sí todo lo asignado, aunque se cancelara', async () => {
    const data: any = await setup().exportData(portal);
    expect(data.tasks.map((t: any) => t.title).sort()).toEqual(['Asignada', 'Asignada y cancelada', 'Completada', 'Entregada']);
  });

  it('el panel tampoco los incluye', async () => {
    const data: any = await setup().dashboard(portal);
    expect(data.tasks.map((t: any) => t.title).sort()).toEqual(['Asignada', 'Completada', 'Entregada']);
  });
});
