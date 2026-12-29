import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import type { ReactNode } from 'react';

/* «Programar una cita» con la página real de la agenda. Datos 100 % ficticios. */

jest.mock('next/link', () => ({ __esModule: true, default: ({ children }: { children: ReactNode }) => children }));
jest.mock('../components/Sidebar', () => ({ __esModule: true, default: () => null }));
jest.mock('@/lib/clinical', () => ({
  ...(jest.requireActual('../lib/clinical') as object),
  useViewer: () => ({ userId: 't1', role: 'OWNER', isClinician: true }),
}));

import AgendaPage from '../app/agenda/page';
import { resetSessionRedirectForTests } from '../lib/api';
import { mount } from './mini-render';

const globals = globalThis as any;
const saved = { window: globals.window, document: globals.document, FormData: globals.FormData, fetch: globals.fetch };
const patient = {
  id: 'p1', firstName: 'Lucía', lastName: 'Inventada', status: 'ACTIVE',
  summary: { activeProcess: { id: 'c1', modality: 'IN_PERSON', hasActiveProcess: true, status: 'ACTIVE', therapist: { id: 't1', firstName: 'Marta', lastName: 'Ficticia' } } },
};
const occurrence = { date: '2027-01-12', startsAt: '2027-01-12T09:00:00.000Z', endsAt: '2027-01-12T09:50:00.000Z', conflict: null };
let view: ReturnType<typeof mount>;
let posts: { path: string; body: any }[];
let clock: number;
/** Al cerrar una cita se corta esa petición, o se queda sin red también la recarga. */
let closing: 'solo esa' | 'todo';
let loads: string[];
let expired: boolean;
let offline: boolean;
let assign: jest.Mock;
let week: any[];
let answer: (() => Response) | null;

beforeEach(async () => {
  resetSessionRedirectForTests();
  posts = []; loads = []; answer = null; expired = false; offline = false; assign = jest.fn(); week = [];
  clock = new Date(2027, 0, 5, 9, 2).getTime(); // martes
  jest.useFakeTimers({ now: clock, doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask', 'setTimeout', 'setInterval', 'performance'] });
  const nothing = () => undefined;
  globals.window = {
    innerWidth: 1440, innerHeight: 900, location: { search: '?new=true', pathname: '/agenda/', assign }, confirm: () => true, dispatchEvent: () => true, history: { replaceState: nothing },
    matchMedia: () => ({ matches: false, addEventListener: nothing, removeEventListener: nothing }),
    addEventListener: nothing, removeEventListener: nothing, setInterval: () => 0, clearInterval: nothing, setTimeout: () => 0, clearTimeout: nothing,
    requestAnimationFrame: () => 0, cancelAnimationFrame: nothing,
  };
  globals.document = { cookie: '', getElementById: () => null, querySelector: () => null, addEventListener: nothing, removeEventListener: nothing };
  // Lee los campos pintados, como haría el navegador.
  globals.FormData = class {
    get(name: string) {
      for (const type of ['input', 'select', 'textarea']) {
        try { const { props } = view.find(type, (p) => p.name === name); return props.value ?? props.defaultValue ?? ''; } catch { /* otra etiqueta */ }
      }
      return null;
    }
  };
  globals.fetch = async (url: string, init?: RequestInit) => {
    const path = String(url).replace(/^.*\/v1/, '');
    if (path === '/auth/refresh') return new Response('{}', { status: 401 });
    if (init?.method === 'POST') {
      posts.push({ path, body: JSON.parse(String(init.body)) });
      if (answer) return answer();
      return new Response(JSON.stringify({ seriesId: 'x', timeZone: 'Europe/Madrid', total: 1, available: 1, requested: 1, dates: [occurrence], created: [{ id: 's1', ...occurrence }], skipped: [] }), { status: 200 });
    }
    if (init?.method === 'PATCH') { offline = offline || closing === 'todo'; throw new TypeError('Failed to fetch'); }
    if (path.startsWith('/sessions?')) loads.push(path);
    if (expired) return new Response('{"message":"Unauthorized"}', { status: 401 });
    if (offline) throw new TypeError('Failed to fetch');
    return new Response(JSON.stringify(path.startsWith('/patients') ? { data: [patient], total: 1 } : { data: week, total: week.length }), { status: 200 });
  };
  view = mount(<AgendaPage />);
  await view.settle();
  view.change('select', (p) => p.name === 'patientId', 'p1');
});
afterEach(() => {
  jest.useRealTimers();
  Object.assign(globals, saved);
});

const submit = async () => {
  void view.find('form').props.onSubmit({ preventDefault: () => undefined, currentTarget: { reset: () => undefined } });
  await view.settle();
};
const startsAt = () => view.find('input', (p) => p.name === 'startsAt').props.value;
const nextWeek = async () => { view.find('button', (p) => p['aria-label'] === 'Semana siguiente').props.onClick(); await view.settle(); };
const chooseRepeat = async () => { view.find('input', (p) => p.type === 'checkbox').props.onChange({ target: { checked: true } }); await view.settle(); };
const writeTime = async (text: string) => { view.change('input', (p) => p.role === 'combobox', text); await view.settle(); };

describe('Programar una cita', () => {
  it('cambiar de semana con el formulario abierto no cambia el inicio propuesto', async () => {
    const before = startsAt();
    expect(before).toBe('2027-01-05T09:05');
    await nextWeek();
    expect(startsAt()).toBe(before);
  });

  it('las citas que se crean son las de la vista previa, aunque se cambie de semana en medio', async () => {
    await chooseRepeat();
    await submit();
    expect(posts.map((post) => post.path)).toEqual(['/sessions/series/preview']);
    await nextWeek();
    clock += 5_000; // ya no es la segunda pulsación de un doble clic
    jest.setSystemTime(clock);
    await submit();
    expect(posts.map((post) => post.path)).toEqual(['/sessions/series/preview', '/sessions/series']);
    expect(posts[1].body).toEqual(posts[0].body);
  });

  it.each([['112'], ['1']])('una hora a medio escribir («%s») no crea la cita suelta ni la repetida', async (text) => {
    await writeTime(text);
    await submit();
    expect(view.text()).toContain('Selecciona la fecha y hora de inicio.');
    await chooseRepeat();
    await submit();
    expect(view.text()).toContain('La fecha de inicio no es válida.');
    expect(posts).toEqual([]);
  });

  it('control: con la hora completa sí se crea', async () => {
    await writeTime('1125');
    await submit();
    expect(posts).toEqual([{ path: '/sessions', body: expect.objectContaining({ startsAt: new Date('2027-01-05T11:25').toISOString() }) }]);
  });

  /** Texto del formulario: el aviso tiene que estar dentro, no en la cabecera de la agenda. */
  const formText = () => { const read = (node: any): string => (typeof node === 'string' ? node : node.children.map(read).join(' ')); return read(view.find('form')); };
  const patientChosen = () => view.find('select', (p) => p.name === 'patientId').props.value;

  it('si se corta la conexión, lo dice junto al botón, conserva el formulario y recarga la agenda', async () => {
    answer = () => { throw new TypeError('Failed to fetch'); };
    loads = [];
    await submit();
    expect(formText()).toContain('No sabemos si la cita se ha guardado. Mira la agenda antes de repetir.');
    expect(view.text()).not.toMatch(/Failed to fetch|se ha creado correctamente/);
    expect(patientChosen()).toBe('p1');
    expect(startsAt()).toBe('2027-01-05T09:05');
    expect(loads).toHaveLength(1);
    // Repetir y que salga bien quita el aviso.
    answer = null;
    await submit();
    expect(view.text()).toContain('La sesión se ha creado correctamente.');
    expect(view.text()).not.toContain('No sabemos si');
  });

  it('sin confirmar, enseña la semana de esa cita, que es donde hay que mirar', async () => {
    await nextWeek(); await nextWeek();
    answer = () => new Response('{"message":"Internal server error"}', { status: 500 });
    loads = [];
    await submit();
    expect(loads).toHaveLength(1);
    expect(decodeURIComponent(loads[0])).toContain(`from=${new Date(2027, 0, 4).toISOString()}`);
    expect(startsAt()).toBe('2027-01-05T09:05');
    expect(formText()).toContain('No sabemos si la cita se ha guardado.');
  });

  it('un rechazo (horario ocupado) se lee junto al botón tal cual, sin recargar', async () => {
    answer = () => new Response('{"message":"Ese horario ya está ocupado."}', { status: 409 });
    loads = [];
    await submit();
    expect(formText()).toContain('Ese horario ya está ocupado.');
    expect(formText()).not.toContain('No sabemos si');
    expect(loads).toEqual([]);
    expect(patientChosen()).toBe('p1');
  });

  it.each([['la misma semana', 0], ['otra semana', 2]])('sin respuesta y con la sesión caducada (%s): no va a la entrada y conserva lo escrito', async (_name, weeks) => {
    for (let i = 0; i < weeks; i += 1) await nextWeek();
    answer = () => { expired = true; throw new TypeError('Failed to fetch'); };
    loads = [];
    await submit();
    expect(loads.length).toBeGreaterThan(0);
    expect(assign).not.toHaveBeenCalled();
    expect(formText()).toContain('No sabemos si la cita se ha guardado.');
    expect(patientChosen()).toBe('p1');
    expect(startsAt()).toBe('2027-01-05T09:05');
  });

  it.each([
    ['solo esa', 'No sabemos si el cambio de la cita se ha guardado. Mira cómo está en la agenda antes de repetirlo.'],
    ['todo', 'No sabemos si el cambio de la cita se ha guardado, y la agenda no se ha podido actualizar. Pulsa «Reintentar»'],
  ])('cerrar una cita sin respuesta (se corta: %s)', async (cut, text) => {
    closing = cut as typeof closing;
    week = [{ id: 's9', startsAt: '2027-01-04T09:00:00.000Z', endsAt: '2027-01-04T09:50:00.000Z', status: 'SCHEDULED', type: 'INDIVIDUAL', therapistId: 't1', therapist: { id: 't1', firstName: 'Marta', lastName: 'Ficticia' }, patient: { id: 'p1', firstName: 'Lucía', lastName: 'Inventada' }, patientId: 'p1' }];
    await nextWeek();
    view.find('button', (props) => props['aria-label'] === 'Semana anterior').props.onClick();
    await view.settle();
    view.find('button', (props) => props.className === 'appt-complete').props.onClick();
    await view.settle();
    expect(view.text()).toContain(text);
    expect(view.text().includes('Reintentar')).toBe(cut === 'todo');
    expect(view.text()).not.toMatch(/Failed to fetch/);
  });
});
