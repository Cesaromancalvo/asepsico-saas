import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import type { ReactNode } from 'react';

/* La agenda enseña la semana elegida aunque las respuestas lleguen desordenadas. Datos 100 % ficticios. */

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
const nothing = () => undefined;
const patient = { id: 'p1', firstName: 'Lucía', lastName: 'Inventada', status: 'ACTIVE', summary: { activeProcess: null } };
const appointment = (startsAt: string) => ({
  id: `s-${startsAt}`, status: 'SCHEDULED', type: 'INDIVIDUAL', startsAt, endsAt: new Date(Date.parse(startsAt) + 3_000_000).toISOString(),
  patient, therapist: { id: 't1', firstName: 'Marta', lastName: 'Ficticia' },
});
/** Peticiones de citas sin contestar, en el orden en que salieron. */
let asked: { from: string; answer: (sessions: unknown[]) => void; fail: () => void }[];
let finishPost: () => void;
let view: ReturnType<typeof mount>;

function open(search: string) {
  globals.window.location.search = search;
  view = mount(<AgendaPage />);
}

beforeEach(() => {
  asked = [];
  jest.useFakeTimers({ now: new Date(2027, 0, 5, 9, 2), doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask', 'setTimeout', 'setInterval', 'performance'] });
  globals.window = {
    location: { search: '', pathname: '/agenda/' }, history: { replaceState: nothing },
    matchMedia: () => ({ matches: false, addEventListener: nothing, removeEventListener: nothing }),
    addEventListener: nothing, removeEventListener: nothing, setInterval: () => 0, clearInterval: nothing, setTimeout: () => 0, clearTimeout: nothing,
  };
  globals.document = { cookie: '', getElementById: () => null };
  globals.FormData = class {
    get(name: string) { return ({ patientId: 'p1', startsAt: '2027-01-06T10:00', duration: '50' } as Record<string, string>)[name] ?? null; }
  };
  globals.fetch = (url: string, init?: RequestInit) => {
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
    if (init?.method === 'POST') return new Promise((resolve) => { finishPost = () => resolve(json({ id: 'nueva' })); });
    if (!String(url).includes('/sessions?')) return Promise.resolve(json({ data: [patient], total: 1 }));
    return new Promise((resolve) => {
      asked.push({
        from: new URL(String(url), 'http://x').searchParams.get('from') ?? '',
        answer: (sessions) => resolve(json({ data: sessions, total: sessions.length })),
        fail: () => resolve(json({ message: 'La API no responde' }, 503)),
      });
    });
  };
});
afterEach(() => { jest.useRealTimers(); Object.assign(globals, saved); });

const monday = (day: number, month = 0) => new Date(2027, month, day).toISOString();
const nextWeek = async () => { view.find('button', (p) => p['aria-label'] === 'Semana siguiente').props.onClick(); await view.settle(); };

describe('semana de la agenda con respuestas desordenadas', () => {
  it('?semana=: la respuesta tardía de la semana actual no borra las citas de la pedida', async () => {
    open('?semana=2027-02-10');
    await view.settle();
    expect(asked.map((r) => r.from)).toEqual([monday(4), monday(8, 1)]);
    asked[1].answer([appointment('2027-02-10T10:00:00.000Z')]);
    await view.settle();
    expect(view.text()).toContain('1 sesión');
    asked[0].answer([]);
    await view.settle();
    expect(view.text()).toContain('1 sesión');
    expect(view.text()).toContain('Lucía Inventada');
  });

  it('un error tardío de otra semana no tapa la que se está viendo', async () => {
    open('');
    await nextWeek();
    asked[1].answer([appointment('2027-01-12T10:00:00.000Z')]);
    await view.settle();
    asked[0].fail();
    await view.settle();
    expect(view.text()).toContain('1 sesión');
    expect(view.text()).not.toContain('Reintentar');
  });

  it('mientras falta la semana elegida sigue cargando, aunque ya haya llegado la anterior', async () => {
    open('');
    await nextWeek();
    asked[0].answer([]);
    await view.settle();
    expect(view.text()).not.toContain('0 sesiones');
    asked[1].fail();
    await view.settle();
    expect(view.text()).toContain('Reintentar');
  });

  it('si se cambia de semana mientras se guarda una cita, se recarga la semana que se ve', async () => {
    open('?new=true');
    await view.settle();
    asked[0].answer([]);
    await view.settle();
    void view.find('form').props.onSubmit({ preventDefault: nothing, currentTarget: { reset: nothing } });
    await view.settle();
    await nextWeek();
    finishPost();
    await view.settle();
    expect(asked.map((r) => r.from)).toEqual([monday(4), monday(11), monday(11)]);
  });
});
