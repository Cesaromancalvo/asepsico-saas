import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DashboardService } from '../src/dashboard/dashboard.service';

/**
 * Enlaces de «Requiere tu atención» (GET /dashboard): cada aviso abre lo suyo, así que el parámetro
 * del enlace tiene que ser el que lee la pantalla de destino. Datos 100 % ficticios, sin base de datos.
 */
const WEB_MESSAGES_PAGE = join(__dirname, '../../web/app/messages/page.tsx');

function dashboardWith(unread: Array<{ id: string; patientId: string }>) {
  const prisma: any = {
    workspaceMember: {
      findFirst: jest.fn(async () => ({
        userId: 'u-1', role: 'THERAPIST', isClinician: true, onboardingStep: 0, onboardingCompletedAt: null, onboardingDismissedAt: null,
        user: { firstName: 'Nombre', lastName: 'Ficticio' }, workspace: { name: 'Consulta ficticia' },
      })),
    },
    session: { findMany: jest.fn(async () => []), count: jest.fn(async () => 0) },
    patient: { count: jest.fn(async () => 2), findMany: jest.fn(async () => []) },
    therapeuticTask: { findMany: jest.fn(async () => []) },
    message: {
      findMany: jest.fn(async () => unread.map(({ id, patientId }) => ({
        id, conversation: { patient: { id: patientId, firstName: 'Paciente', lastName: 'Ficticio' } },
      }))),
    },
  };
  return new DashboardService(prisma);
}

describe('Dashboard: enlaces de los avisos de mensajes', () => {
  const actor = { sub: 'u-1', role: 'THERAPIST', workspaceId: 'ws-1', email: 'profesional@example.com' } as any;

  it('cada aviso enlaza con la conversación de su paciente', async () => {
    const result: any = await dashboardWith([{ id: 'm1', patientId: 'p1' }, { id: 'm2', patientId: 'p2' }]).get(actor);
    const links = result.attention.filter((item: any) => item.type === 'MESSAGE').map((item: any) => item.href);
    expect(links).toEqual(['/messages?patientId=p1', '/messages?patientId=p2']);
  });

  it('la pantalla de mensajes lee el parámetro que lleva el enlace', async () => {
    const result: any = await dashboardWith([{ id: 'm1', patientId: 'p1' }]).get(actor);
    const [parameter] = [...new URL(result.attention[0].href, 'https://app.example').searchParams.keys()];
    expect(readFileSync(WEB_MESSAGES_PAGE, 'utf8')).toContain(`URLSearchParams(window.location.search).get('${parameter}')`);
  });
});
