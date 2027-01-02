import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ComponentProps, ReactNode } from 'react';

/* «Mi jornada con color»: datos ficticios; ningún paciente real. */

let mockViewer: any;
let mockDemo = false;
jest.mock('next/navigation', () => ({ usePathname: () => '/', useRouter: () => ({ push: () => undefined }) }));
jest.mock('next/link', () => ({ __esModule: true, default: ({ children, ...props }: ComponentProps<'a'> & { children: ReactNode }) => <a {...props}>{children}</a> }));
jest.mock('../components/Sidebar', () => ({ __esModule: true, default: () => null }));
jest.mock('../components/AdminDayView', () => ({ __esModule: true, default: () => <p>Jornada de recepción</p> }));
jest.mock('../components/SampleDataNotice', () => ({ __esModule: true, default: () => null }));
jest.mock('../lib/clinical', () => ({ ...(jest.requireActual('../lib/clinical') as object), useViewer: () => mockViewer }));
jest.mock('../lib/environment', () => ({ ...(jest.requireActual('../lib/environment') as object), fetchIsDemoEnvironment: async () => mockDemo }));
const mockApi = jest.fn<(path: string, init?: unknown, options?: unknown) => Promise<unknown>>();
jest.mock('../lib/api', () => ({ ...(jest.requireActual('../lib/api') as object), api: (...args: [string]) => mockApi(...args) }));

import Home from '../app/page';
import { daySummary, greetingFor, mayHaveMore, peopleCount, peopleLabel, pickNextSession, sessionDetail, startsIn, waitingRows, weekCounts, weekRange, weekView } from '../lib/day-view';
import { sessionTypeLabel } from '../lib/session-type';
import { mount } from './mini-render';

const NOW = new Date(2027, 0, 12, 9, 35); // martes
const pid = (n: number) => `cpaciente${String(n).padStart(16, '0')}`;
const day = (d: number, h: number, m = 0) => new Date(2027, 0, d, h, m).toISOString();
const session = (id: string, h: number, over: Record<string, unknown> = {}) => ({
  id, startsAt: day(12, h), endsAt: day(12, h, 50), status: 'SCHEDULED', type: 'INDIVIDUAL', therapistId: 'u',
  patient: { id: pid(1), firstName: 'Nora', lastName: 'Ficticia' }, clinicalProcess: { modality: 'ONLINE' }, ...over,
});
const attention = (type: string, n: number, name: string) => ({
  TASK_REVIEW: { id: `task-${n}`, type, title: `Revisar tarea de ${name}`, subtitle: '', href: `/patients/${pid(n)}/tasks` },
  MESSAGE: { id: `message-${n}-${Math.random()}`, type, title: `Mensaje de ${name}`, subtitle: '', href: `/messages?patientId=${pid(n)}` },
  FOLLOW_UP: { id: `followup-${n}`, type, title: `Revisar seguimiento de ${name}`, subtitle: '', href: `/patients/${pid(n)}` },
} as Record<string, any>)[type];
const request = (n: number, type = 'NEW') => ({ id: `r${n}`, type, status: 'PENDING', startsAt: day(14, 17), endsAt: day(14, 17, 50), patient: { id: pid(n), firstName: 'Lucía', lastName: 'Ficticia' }, therapist: { id: 'u', firstName: 'Olga', lastName: 'Ficticia' } }) as any;

describe('cálculos', () => {
  const viewer = { userId: 'u', role: 'OWNER', isClinician: true } as any;

  it('la próxima cita es la primera programada propia; nunca una cancelada ni una ya empezada', () => {
    const list = [session('pasada', 9), session('cancelada', 10, { status: 'CANCELLED' }), session('equipo', 10, { therapistId: 'otra' }), session('mía', 12)];
    expect(pickNextSession(list, viewer, NOW)?.id).toBe('mía');
    expect(pickNextSession(list.slice(0, 3), viewer, NOW)?.id).toBe('equipo');
    expect(pickNextSession(list.slice(0, 2), viewer, NOW)).toBeNull();
  });

  it('saluda según la hora de Madrid, también con el navegador en otra zona y en verano', () => {
    const at = (iso: string) => greetingFor('Marta', new Date(iso));
    // Invierno: Madrid = UTC+1.
    expect(['04:59', '05:00', '12:59', '13:00', '19:59', '20:00', '23:30'].map((t) => at(`2027-01-12T${t}:00Z`))).toEqual([
      'Buenas noches, Marta', 'Buenos días, Marta', 'Buenos días, Marta', 'Buenas tardes, Marta', 'Buenas tardes, Marta', 'Buenas noches, Marta', 'Buenas noches, Marta',
    ]);
    // Verano: Madrid = UTC+2.
    expect(['03:59', '04:00', '12:00', '19:00'].map((t) => at(`2027-07-12T${t}:00Z`))).toEqual(['Buenas noches, Marta', 'Buenos días, Marta', 'Buenas tardes, Marta', 'Buenas noches, Marta']);
    expect(greetingFor('  ', new Date('2027-01-12T09:00:00Z'))).toBe('Buenos días');
  });

  it('el tipo de sesión se lee en español, con los valores reales de la API', () => {
    const schema = readFileSync(join(__dirname, '../../api/prisma/schema.prisma'), 'utf8');
    const types = /enum SessionType \{([^}]*)\}/.exec(schema)![1].trim().split(/\s+/);
    expect(types.map((type) => [type, sessionDetail(session('x', 10, { type }) as any)])).toEqual([
      ['INDIVIDUAL', 'Individual · 50\u00a0min · Online'], ['COUPLE', 'Pareja · 50\u00a0min · Online'], ['FAMILY', 'Familiar · 50\u00a0min · Online'],
      ['GROUP', 'Grupal · 50\u00a0min · Online'], ['FOLLOW_UP', 'Seguimiento · 50\u00a0min · Online'], ['ASSESSMENT', 'Evaluación · 50\u00a0min · Online'],
    ]);
    expect(sessionTypeLabel('TIPO_NUEVO')).toBe('Sesión');
    // Las demás pantallas que lo enseñan usan la misma etiqueta, nunca el código.
    for (const path of ['app/agenda/page.tsx', 'app/agenda/session/page.tsx', 'app/portal/page.tsx', 'components/AdminDayView.tsx']) {
      const code = readFileSync(join(__dirname, '..', path), 'utf8');
      expect(code).toContain('sessionTypeLabel');
      expect(code).not.toMatch(/\?\? ?session\.type|\{session\.type\}/);
    }
  });

  it('cuánto falta', () => {
    expect([day(12, 9, 35), day(12, 10, 30), day(12, 11, 35), day(12, 12, 55)].map((iso) => startsIn(iso, NOW))).toEqual(['ahora', 'en 55 min', 'en 2 h', 'en 3 h 20 min']);
  });

  it('el resumen dice aparte las canceladas, las que no vinieron y las que siguen sin cerrar', () => {
    const list = [session('a', 7), session('b', 8, { status: 'COMPLETED' }), session('c', 9), session('d', 12), session('e', 13, { status: 'CANCELLED' }), session('f', 8, { status: 'NO_SHOW' })];
    expect(daySummary(list, NOW)).toBe('1 hecha, 1 en curso, 1 por delante, 1 sin cerrar, 1 cancelada, 1 no vino');
  });

  it('una fila por persona y motivo, con su destino', () => {
    const rows = waitingRows([attention('TASK_REVIEW', 1, 'Irene F.'), attention('MESSAGE', 2, 'Carla F.'), attention('MESSAGE', 2, 'Carla F.'), attention('FOLLOW_UP', 1, 'Irene F.')], [request(3), request(4, 'CANCEL'), { ...request(5), status: 'EXPIRED' }], 'u');
    expect(rows.map((row) => [row.name, row.text, row.action, row.href])).toEqual([
      ['Carla F.', '2 mensajes sin leer', 'Responder', expect.stringContaining('/messages')],
      ['Irene F.', 'Tarea entregada', 'Revisar', `/patients/view/tasks/?id=${pid(1)}&filtro=por-revisar`],
      ['Lucía Ficticia', 'Pide cita: jue 14, 17:00', 'Contestar', '/agenda/solicitudes'],
      ['Lucía Ficticia', 'Pide cancelar su cita', 'Contestar', '/agenda/solicitudes'],
      ['Irene F.', 'Sin próxima cita', 'Dar cita', `/agenda?patientId=${pid(1)}`],
    ]);
    expect(peopleCount(rows)).toBe(4);
  });

  it('una solicitud para otra persona del equipo dice para quién es; la propia, no', () => {
    const other = { ...request(4), therapist: { id: 'otra', firstName: 'Marta', lastName: 'Ficticia' } };
    expect(waitingRows([], [request(3), other], 'u').map((row) => row.text)).toEqual(['Pide cita: jue 14, 17:00', 'Pide cita: jue 14, 17:00 · Para Marta']);
  });

  it('si la API llega a su tope, dice «al menos»', () => {
    expect(mayHaveMore([], { pendingReviews: 5, unreadMessages: 0, followUps: 0 })).toBe(true);
    expect(mayHaveMore([], { pendingReviews: 4, unreadMessages: 0, followUps: 0 })).toBe(false);
    expect([peopleLabel(6, true), peopleLabel(1, false)]).toEqual(['al menos 6 personas', '1 persona']);
  });

  it('semana de lunes a viernes; el fin de semana solo si hay sesiones', () => {
    expect(weekRange(new Date(2027, 0, 17, 23)).from).toEqual(new Date(2027, 0, 11));
    const at = (d: number, status = 'SCHEDULED') => ({ id: `${d}`, startsAt: day(d, 10), endsAt: day(d, 11), status });
    const week = weekView([at(11, 'COMPLETED'), at(11), at(12), at(14), at(14, 'CANCELLED')], NOW);
    expect(week.days.map((d) => `${d.short}${d.total}`)).toEqual(['Lun2', 'Mar1', 'Mié0', 'Jue1', 'Vie0']);
    expect(weekCounts(week)).toBe('1 hecha, 2 por hacer, 1 sin cerrar');
    expect(weekView([at(16)], NOW).days.map((d) => d.short)).toContain('Sáb');
  });
});

describe('pantalla', () => {
  const g = globalThis as any;
  const saved = { window: g.window, document: g.document };
  let answers: Record<string, unknown>;
  let view: ReturnType<typeof mount>;

  beforeEach(() => {
    jest.useFakeTimers({ now: NOW, doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'] });
    g.window = { setInterval: () => 0, clearInterval: () => undefined, addEventListener: () => undefined, removeEventListener: () => undefined };
    g.document = { addEventListener: () => undefined, removeEventListener: () => undefined };
    mockDemo = false;
    mockViewer = { userId: 'u', role: 'THERAPIST', isClinician: true, firstName: 'Marta' };
    answers = {
      '/dashboard': {
        professional: { firstName: 'Marta', lastName: 'Ficticia', role: 'THERAPIST' },
        summary: { sessionsToday: 3, pendingReviews: 5, unreadMessages: 1, followUps: 0 },
        sessions: [session('hecha', 8, { status: 'COMPLETED' }), session('proxima', 10), session('tarde', 16)],
        attention: [attention('MESSAGE', 2, 'Carla F.')],
        onboarding: { step: 3, completed: true, dismissed: false, checklist: [] },
      },
      '/scheduling/requests': [request(3)],
      '/sessions': { data: [session('hecha', 8, { status: 'COMPLETED' }), session('proxima', 10)], total: 2 },
      '/notifications': [],
    };
    mockApi.mockReset();
    mockApi.mockImplementation(async (path) => {
      const key = Object.keys(answers).sort((a, b) => b.length - a.length).find((prefix) => path.startsWith(prefix));
      const answer = key ? answers[key] : null;
      if (answer instanceof Error) throw answer;
      return answer;
    });
  });
  afterEach(() => { jest.useRealTimers(); Object.assign(g, saved); });
  const show = async () => { view = mount(<Home />); await view.settle(); };
  const link = (name: string) => view.find('a', (_p, text) => text === name).props.href;

  it('de la próxima cita a «Preparar la sesión» en un toque', async () => {
    await show();
    expect(link('Preparar sesión')).toBe('/agenda/session/?id=proxima&preparar=1');
    expect(view.text()).toContain('Próxima, en 25 min');
    expect(view.text()).toContain('Martes 12 de enero. Hoy tienes 3 sesiones y al menos 2 personas te están esperando.');
    expect(view.text()).toContain('5 o más');
  });

  it('las demás citas se abren y se pliegan con un botón que dice su estado', async () => {
    await show();
    const more = () => view.find('button', (p) => p['aria-controls'] === 'day-rest');
    expect(more().props['aria-expanded']).toBe(false);
    more().props.onClick();
    await view.settle();
    expect(more().props['aria-expanded']).toBe(true);
    expect(view.text()).toContain('Ocultar las otras 2');
    expect(view.text()).toContain('Hecha');
  });

  it('una cita empezada y sin cerrar sigue preguntando, fuera de lo plegado', async () => {
    (answers['/dashboard'] as any).sessions[0].status = 'SCHEDULED';
    await show();
    expect(view.find('ul', (p) => p['aria-label'] === 'Sesiones por cerrar')).toBeTruthy();
    expect(view.text()).toContain('¿Se hizo esta sesión?');
  });

  it('si fallan solicitudes y semana, la jornada se ve igual y cada tarjeta lo dice', async () => {
    answers['/scheduling/requests'] = new Error('red');
    answers['/sessions'] = new Error('red');
    await show();
    expect(link('Preparar sesión')).toContain('preparar=1');
    expect(view.text()).toContain('No hemos podido cargar las solicitudes de cita.');
    expect(view.text()).toContain('No hemos podido cargar la semana.');
  });

  it('titular con citas de su equipo: no lo llama «tu semana»', async () => {
    await show();
    expect(view.text()).toContain('Tu semana');
    (answers['/sessions'] as any).data.push(session('otra', 11, { therapistId: 'otra' }));
    await show();
    expect(view.text()).toContain('La semana de la consulta');
  });

  it('recepción y titular que no atiende siguen en su vista y no piden nada clínico', async () => {
    for (const role of ['ASSISTANT', 'OWNER']) {
      mockViewer = { userId: 'u', role, isClinician: false };
      await show();
      expect(view.text()).toBe('Jornada de recepción');
    }
    expect(mockApi).not.toHaveBeenCalled();
  });

  it('en el espacio de prueba siguen las «Tres cosas para probar»', async () => {
    mockDemo = true;
    mockViewer = { ...mockViewer, role: 'OWNER' };
    answers['/sample-data/first-steps'] = { visible: true, steps: { agenda: false, taskReview: false, portal: false }, portalUrl: null };
    await show();
    expect(link('Tres cosas para probar: 0 de 3 hechas')).toBe('#tres-cosas');
    expect(view.find('h2', (_p, text) => text === 'Tres cosas para probar')).toBeTruthy();
    expect(view.text().indexOf('Preparar sesión')).toBeLessThan(view.text().indexOf('Con los pacientes inventados'));
  });
});
