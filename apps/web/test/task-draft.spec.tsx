import { afterEach, expect, it, jest } from '@jest/globals';
import type { ReactNode } from 'react';

/* Tareas del paciente: «Guardar borrador» no se la asigna. Datos ficticios. */

jest.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams('id=caaaaaaaaaaaaaaaaaaaaaaaa'), useRouter: () => ({ push: () => undefined }) }));
jest.mock('next/link', () => ({ __esModule: true, default: ({ children }: { children: ReactNode }) => children }));
jest.mock('../components/Sidebar', () => ({ __esModule: true, default: () => null }));
jest.mock('../components/ClinicalSubpageGate', () => ({ __esModule: true, default: ({ children }: { children: ReactNode }) => children }));

import TasksPage from '../app/patients/view/tasks/page';
import { mount } from './mini-render';

const g = globalThis as any;
const original = { window: g.window, document: g.document, fetch: g.fetch, FormData: g.FormData };
afterEach(() => { Object.assign(g, original); });

it.each([['Guardar borrador', true, 'Borrador guardado.'], ['Asignar al paciente', false, 'Tarea asignada.']])('%s: saveAsDraft %s', async (label, saveAsDraft, notice) => {
  const sent: any[] = [];
  g.window = { location: { pathname: '/', search: '', hash: '' }, addEventListener: () => undefined, removeEventListener: () => undefined };
  g.document = { cookie: '', getElementById: () => null };
  // Como en el navegador: FormData(form) no incluye el botón con el que se envía.
  g.FormData = class { get(name: string) { return name === 'title' ? 'Registro ficticio' : name === 'action' ? null : ''; } };
  g.fetch = async (url: string, init: RequestInit = {}) => {
    if (init.method === 'POST') { sent.push(JSON.parse(String(init.body))); return new Response('{}', { status: 201 }); }
    return new Response(JSON.stringify(/patients\/\w+$/.test(url) ? { id: 'c1', firstName: 'Ana', lastName: 'Ficticia', status: 'ACTIVE' } : []));
  };
  const view = mount(<TasksPage />);
  await view.settle();
  const submitter = view.find('button', (_p, text) => text === label).props;
  void view.find('form').props.onSubmit({ preventDefault: () => undefined, currentTarget: { reset: () => undefined }, nativeEvent: { submitter } });
  await view.settle();
  expect(sent).toEqual([{ title: 'Registro ficticio', saveAsDraft }]);
  expect(view.text()).toContain(notice);
});
