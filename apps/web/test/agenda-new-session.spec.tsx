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

beforeEach(async () => {
  posts = [];
  clock = new Date(2027, 0, 5, 9, 2).getTime(); // martes
  jest.useFakeTimers({ now: clock, doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask', 'setTimeout', 'setInterval', 'performance'] });
  const nothing = () => undefined;
  globals.window = {
    innerWidth: 1440, innerHeight: 900, location: { search: '?new=true', pathname: '/agenda/' }, history: { replaceState: nothing },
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
    if (init?.method === 'POST') {
      posts.push({ path, body: JSON.parse(String(init.body)) });
      return new Response(JSON.stringify({ seriesId: 'x', timeZone: 'Europe/Madrid', total: 1, available: 1, requested: 1, dates: [occurrence], created: [{ id: 's1', ...occurrence }], skipped: [] }), { status: 200 });
    }
    return new Response(JSON.stringify(path.startsWith('/patients') ? { data: [patient], total: 1 } : { data: [], total: 0 }), { status: 200 });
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
});
