import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { appHref } from '../../web/lib/routes';
import { DashboardService } from '../src/dashboard/dashboard.service';

/**
 * Enlaces que devuelve GET /dashboard: cada aviso abre lo suyo (el parámetro del enlace es el que lee
 * la pantalla de destino) y todas las rutas existen en la web. Datos 100 % ficticios, sin base de datos.
 */
const WEB_APP = join(__dirname, '../../web/app');
const WEB_MESSAGES_PAGE = join(WEB_APP, 'messages/page.tsx');

type Extra = { tasks?: object[]; withoutNextSession?: object[] };

function dashboardWith(unread: Array<{ id: string; patientId: string }>, extra: Extra = {}) {
  const prisma: any = {
    workspaceMember: {
      findFirst: jest.fn(async () => ({
        userId: 'u-1', role: 'THERAPIST', isClinician: true, onboardingStep: 0, onboardingCompletedAt: null, onboardingDismissedAt: null,
        user: { firstName: 'Nombre', lastName: 'Ficticio' }, workspace: { name: 'Consulta ficticia' },
      })),
    },
    session: { findMany: jest.fn(async () => []), count: jest.fn(async () => 0) },
    patient: { count: jest.fn(async () => 2), findMany: jest.fn(async () => extra.withoutNextSession ?? []) },
    therapeuticTask: { findMany: jest.fn(async () => extra.tasks ?? []) },
    message: {
      findMany: jest.fn(async () => unread.map(({ id, patientId }) => ({
        id, conversation: { patient: { id: patientId, firstName: 'Paciente', lastName: 'Ficticio' } },
      }))),
    },
  };
  return new DashboardService(prisma);
}

const actor = { sub: 'u-1', role: 'THERAPIST', workspaceId: 'ws-1', email: 'profesional@example.com' } as any;

describe('Dashboard: enlaces de los avisos de mensajes', () => {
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

describe('Dashboard: todas las rutas existen en la web', () => {
  // Con forma de cuid: la web solo traduce las rutas antiguas (/patients/<id>/tasks) con ids válidos.
  const patient = { id: 'cficticio0000000000000001', firstName: 'Paciente', lastName: 'Ficticio' };
  /** La página que abre la web, tras traducir las rutas antiguas como hace la pantalla de inicio. */
  const pageOf = (href: string) => join(WEB_APP, new URL(appHref(href), 'https://app.example').pathname, 'page.tsx');

  it('avisos de cada tipo y primeros pasos', async () => {
    const result: any = await dashboardWith([{ id: 'm1', patientId: patient.id }], {
      tasks: [{ id: 't1', title: 'Tarea ficticia', patient }], withoutNextSession: [patient],
    }).get(actor);
    // Uno de cada tipo: si se añade otro, tiene que entrar en esta comprobación.
    expect(result.attention.map((item: any) => item.type)).toEqual(['TASK_REVIEW', 'MESSAGE', 'FOLLOW_UP']);
    expect(result.onboarding.checklist.map((item: any) => item.key)).toEqual(['profile', 'patient', 'session']);
    const links: string[] = [...result.attention, ...result.onboarding.checklist].map((item: any) => item.href);
    expect(links.filter((href) => !existsSync(pageOf(href)))).toEqual([]);
  });

  it('la comprobación detecta una ruta que no existe', () => {
    expect(existsSync(pageOf('/settings'))).toBe(false);
    expect(existsSync(pageOf(`/patients/${patient.id}/no-existe`))).toBe(false);
  });
});
