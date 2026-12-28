import { afterEach, beforeEach, expect, it, jest } from '@jest/globals';
import type { ReactNode } from 'react';

/* Cita nueva: lo escrito para un paciente no pasa a otro. Datos 100 % ficticios. */

jest.mock('next/link', () => ({ __esModule: true, default: ({ children }: { children: ReactNode }) => children }));
jest.mock('../components/Sidebar', () => ({ __esModule: true, default: () => null }));
const mockViewer = { userId: 't1', role: 'OWNER', isClinician: true };
jest.mock('@/lib/clinical', () => ({ ...(jest.requireActual('../lib/clinical') as object), useViewer: () => mockViewer }));

import AgendaPage from '../app/agenda/page';
import { mount } from './mini-render';

const globals = globalThis as any;
const saved = { window: globals.window, document: globals.document, FormData: globals.FormData, fetch: globals.fetch };
const nothing = () => undefined;
const patient = (id: string, therapist = 't1') => ({ id, firstName: id, lastName: 'Inventada', status: 'ACTIVE', summary: { activeProcess: { id: `cp-${id}`, status: 'ACTIVE', therapist: { id: therapist } } } });
let posted: any[];
let view: ReturnType<typeof mount>;

beforeEach(async () => {
  posted = [];
  globals.window = {
    location: { search: '?new=true', pathname: '/agenda/' }, history: { replaceState: nothing },
    matchMedia: () => ({ matches: false, addEventListener: nothing, removeEventListener: nothing }),
    addEventListener: nothing, removeEventListener: nothing, setInterval: () => 0, clearInterval: nothing, setTimeout: () => 0, clearTimeout: nothing,
  };
  globals.document = { cookie: '', getElementById: () => null };
  // Lo que hay en los campos que se ven, como en el navegador.
  globals.FormData = class {
    get(name: string) {
      if (name === 'startsAt') return '2099-01-06T10:00';
      for (const type of ['textarea', 'select', 'input']) { try { return view.find(type, (p) => p.name === name).props.value ?? null; } catch { /* no está */ } }
      return null;
    }
  };
  globals.fetch = async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') { posted.push(JSON.parse(String(init.body))); return new Response('{}', { status: 201 }); }
    return new Response(JSON.stringify({ data: String(url).includes('/sessions?') ? [] : [patient('Ana'), patient('Berta'), patient('Carla', 'otro')], total: 0 }));
  };
  view = mount(<AgendaPage />);
  await view.settle();
});
afterEach(() => { Object.assign(globals, saved); });

const choose = async (id: string) => { view.change('select', (p) => p.name === 'patientId', id); await view.settle(); };
const note = () => view.find('textarea', (p) => p.name === 'notes').props.value;
const link = () => view.find('input', (p) => p.name === 'videoCallUrl').props.value;

it('Berta sale vacía y al volver a Ana su texto sigue ahí, también tras pasar por quien no admite nota', async () => {
  await choose('Ana');
  view.change('textarea', (p) => p.name === 'notes', 'Nota de Ana');
  view.change('input', (p) => p.name === 'videoCallUrl', 'https://example.test/ana');
  await choose('Berta');
  expect([note(), link()]).toEqual(['', '']);
  await choose('Carla'); // la atiende otro profesional
  expect(() => note()).toThrow();
  await choose('Ana');
  expect([note(), link()]).toEqual(['Nota de Ana', 'https://example.test/ana']);
});

it('la cita de Berta no lleva nada de Ana, y al crearla se borra todo', async () => {
  await choose('Ana');
  view.change('textarea', (p) => p.name === 'notes', 'Nota de Ana');
  view.change('input', (p) => p.name === 'videoCallUrl', 'https://example.test/ana');
  await choose('Berta');
  void view.find('form', (p) => p.className === 'agenda-form').props.onSubmit({ preventDefault: nothing, currentTarget: { reset: nothing } });
  await view.settle();
  expect(posted).toHaveLength(1);
  expect(posted[0]).toMatchObject({ patientId: 'Berta' });
  expect(JSON.stringify(posted[0])).not.toMatch(/ana|notes|videoCallUrl/i);
  view.find('button', (_p, text) => text.includes('Nueva sesión')).props.onClick();
  await view.settle();
  await choose('Ana');
  expect([note(), link()]).toEqual(['', '']);
});

it('al cancelar se borran todos los borradores', async () => {
  await choose('Ana');
  view.change('textarea', (p) => p.name === 'notes', 'Nota de Ana');
  view.find('button', (_p, text) => text === 'Cancelar').props.onClick();
  await view.settle();
  view.find('button', (_p, text) => text.includes('Nueva sesión')).props.onClick();
  await view.settle();
  await choose('Ana');
  expect(note()).toBe('');
});

it('un enlace escrito antes de elegir paciente es para el primero que se elige', async () => {
  view.change('input', (p) => p.name === 'videoCallUrl', 'https://example.test/sala');
  await choose('Ana');
  expect(link()).toBe('https://example.test/sala');
  await choose('Berta');
  expect(link()).toBe('');
});
