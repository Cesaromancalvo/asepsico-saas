import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import type { ReactNode } from 'react';

/* Ficha → Historia clínica: qué se envía exactamente al guardar. Datos ficticios. */

const ID = 'caaaaaaaaaaaaaaaaaaaaaaaa';
const BEA = 'cbbbbbbbbbbbbbbbbbbbbbbbb';
let mockId = ID;
jest.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams(`id=${mockId}`), useRouter: () => ({ push: () => undefined }) }));
jest.mock('next/link', () => ({ __esModule: true, default: ({ children }: { children: ReactNode }) => children }));
jest.mock('../components/Sidebar', () => ({ __esModule: true, default: () => null }));
jest.mock('../components/PatientAccessHistory', () => ({ __esModule: true, default: () => null }));
jest.mock('../components/ExceptionalAccessDialog', () => ({ __esModule: true, default: () => null }));
jest.mock('../components/OpeningReasonPicker', () => ({ __esModule: true, useOpeningReasonPrompt: () => ({ ask: async () => null, dialog: null }) }));
const mockViewer = { userId: 't1', role: 'THERAPIST', isClinician: true };
jest.mock('../lib/clinical', () => ({ ...(jest.requireActual('../lib/clinical') as object), useViewer: () => mockViewer }));

import PatientRecordPage from '../app/patients/view/page';
import { HISTORY_FIELD_LIMITS } from '../lib/clinical-history';
import { mount } from './mini-render';

const FIELDS = ['reasonForConsultation', 'currentProblem', 'personalHistory', 'familyHistory', 'medicalHistory', 'currentMedication', 'primaryDiagnosis', 'riskFactors', 'protectiveFactors', 'clinicalObservations'];
const EMPTY = Object.fromEntries(FIELDS.map((field) => [field, null]));
// Como contesta la API de verdad: sin guardar nunca, createdAt y updatedAt a null; guardada, la fila entera.
const NEVER_SAVED: Record<string, unknown> = { patientId: ID, ...EMPTY, createdAt: null, updatedAt: null };
const SAVED: Record<string, unknown> = { id: 'chistoria0000000000000001', ...NEVER_SAVED, currentProblem: 'Texto anterior', createdAt: '2027-01-05T09:00:00.000Z', updatedAt: '2027-01-05T09:00:00.000Z' };
const DTO = join(__dirname, '../../api/src/patients/dto/update-clinical-history.dto.ts');

const g = globalThis as any;
const original = { window: g.window, document: g.document, fetch: g.fetch };
let history: Record<string, unknown>;
let load: ((id: string) => Promise<Response> | Response) | null;
let patches: Record<string, unknown>[];
let respond: (() => Promise<Response> | Response) | null;
let view: ReturnType<typeof mount>;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

beforeEach(() => {
  mockId = ID; load = null; history = NEVER_SAVED; patches = []; respond = null;
  g.window = { location: { pathname: '/patients/view/', search: '' }, setTimeout: () => 0, clearTimeout: () => undefined, addEventListener: () => undefined, removeEventListener: () => undefined };
  g.document = { cookie: '' };
  g.fetch = async (url: string, init: RequestInit = {}) => {
    const path = url.replace(/^.*\/v1/, '');
    if (init.method === 'PATCH' && /^\/patients\/\w+\/history$/.test(path)) {
      const body = JSON.parse(String(init.body)); patches.push(mockId === ID ? body : { para: path.split('/')[2], ...body });
      if (respond) return respond();
      // Igual que el ValidationPipe de la API (forbidNonWhitelisted).
      const unknown = Object.keys(body).filter((key) => !FIELDS.includes(key));
      return unknown.length ? json({ message: unknown.map((key) => `property ${key} should not exist`) }, 400) : json(history = { ...SAVED, ...history, ...body, updatedAt: SAVED.updatedAt });
    }
    const id = path.split('/')[2]?.split('?')[0];
    if (path.endsWith('/history')) return load ? load(id) : json(history);
    if (path === `/patients/${id}`) return json({ id, firstName: id === ID ? 'Ana' : 'Bea', lastName: 'Ficticia', status: 'ACTIVE', sessions: [], clinicalProcesses: [], summary: { sessionCount: 0, activeProcess: null, lastSession: null, nextSession: null } });
    if (path.startsWith('/clinical-processes')) return json({ data: [{ id: 'cp1', patientId: mockId, therapistId: 't1', title: 'P', status: 'ACTIVE', canReadClinical: true, therapist: { id: 't1', firstName: 'T', lastName: 'T' } }] });
    if (path.endsWith('/consultation-reason')) return json({ patientId: mockId, consultationReason: null });
    return json([]);
  };
});
afterEach(() => { Object.assign(g, original); });

async function openHistory() {
  view = mount(<PatientRecordPage />);
  for (let i = 0; i < 4; i += 1) await view.settle();
  view.find('button', (_p, text) => text === 'Historia clínica').props.onClick();
  await view.settle();
}
const area = (label: string) => {
  const field = view.find('label', (_p, text) => text.startsWith(label));
  return field.children.find((child): child is Exclude<typeof child, string> => typeof child !== 'string' && child.type === 'textarea')!;
};
const write = async (label: string, value: string) => { area(label).props.onChange({ target: { value } }); await view.settle(); };

describe('guardar la historia clínica', () => {
  it.each([['nunca guardada', NEVER_SAVED], ['ya guardada', SAVED]])('historia %s: se envía solo el campo que cambia', async (_name, initial) => {
    history = initial;
    await openHistory();
    await write('Motivo de consulta', 'Motivo ficticio');
    await view.submit();
    expect(patches).toEqual([{ reasonForConsultation: 'Motivo ficticio' }]);
    expect(view.text()).toContain('Historia clínica guardada');
    await write('Medicación actual', 'Otra cosa');
    await view.submit(); // segunda vez, ya con la respuesta del primer guardado
    expect(patches[1]).toEqual({ currentMedication: 'Otra cosa' });
  });

  it('vaciar un campo se envía; sin cambios no se envía nada', async () => {
    history = SAVED;
    await openHistory();
    await view.submit();
    await write('Problema actual', 'Otro');
    await write('Problema actual', 'Texto anterior'); // vuelve a estar como estaba
    await view.submit();
    expect(patches).toEqual([]);
    expect(view.text()).toContain('No hay cambios que guardar');
    await write('Problema actual', '');
    await view.submit();
    expect(patches).toEqual([{ currentProblem: '' }]);
  });

  it('hasta que carga la historia no se puede escribir ni guardar', async () => {
    let release: (response: Response) => void = () => undefined;
    load = () => new Promise<Response>((resolve) => { release = resolve; });
    await openHistory();
    expect(view.text()).toContain('Cargando historia clínica');
    expect(() => area('Motivo de consulta')).toThrow();
    expect(() => view.find('button', (_p, text) => text.startsWith('Guardar'))).toThrow();
    release(json(SAVED));
    await view.settle();
    expect(area('Problema actual').props.value).toBe('Texto anterior');
    expect(patches).toEqual([]);
  });

  it('si la carga falla, tampoco: lo dice y se puede reintentar', async () => {
    load = () => json({ message: 'x' }, 500);
    await openHistory();
    expect(view.text()).toContain('No se ha podido cargar la historia clínica');
    expect(() => area('Motivo de consulta')).toThrow();
    load = null; history = SAVED;
    view.find('button', (_p, text) => text === 'Reintentar').props.onClick();
    await view.settle();
    expect(area('Problema actual').props.value).toBe('Texto anterior');
  });

  it('la respuesta tardía de Ana ni se ve ni se guarda en la ficha de Bea', async () => {
    let releaseAna: (response: Response) => void = () => undefined;
    load = (id) => (id === ID ? new Promise<Response>((resolve) => { releaseAna = resolve; }) : json(NEVER_SAVED));
    view = mount(<PatientRecordPage />);
    for (let i = 0; i < 4; i += 1) await view.settle();
    mockId = BEA;
    view.update(<PatientRecordPage />);
    for (let i = 0; i < 4; i += 1) await view.settle();
    view.find('button', (_p, text) => text === 'Historia clínica').props.onClick();
    await view.settle();
    releaseAna(json(SAVED));
    await view.settle();
    expect(view.text()).toContain('Bea');
    expect(area('Problema actual').props.value).toBe('');
    await write('Motivo de consulta', 'De Bea');
    await view.submit();
    expect(patches).toEqual([{ para: BEA, reasonForConsultation: 'De Bea' }]);
  });

  it('dos pestañas que cambian campos distintos conservan los dos cambios', async () => {
    history = SAVED;
    await openHistory();
    history = { ...history, medicalHistory: 'De la otra pestaña' };
    await write('Medicación actual', 'De esta');
    await view.submit();
    expect(history).toMatchObject({ medicalHistory: 'De la otra pestaña', currentMedication: 'De esta', currentProblem: 'Texto anterior' });
    expect(area('Antecedentes médicos').props.value).toBe('De la otra pestaña');
  });

  it('tras un guardado sin confirmar, el campo se vuelve a enviar aunque quede como estaba', async () => {
    history = SAVED;
    await openHistory();
    await write('Problema actual', 'Quizá guardado');
    respond = () => { throw new TypeError('Failed to fetch'); };
    await view.submit();
    respond = null;
    await write('Problema actual', 'Texto anterior');
    await view.submit();
    expect(patches[1]).toEqual({ currentProblem: 'Texto anterior' });
  });

  it('la lista de campos y sus topes son los del DTO de la API', async () => {
    const dto = Object.fromEntries([...readFileSync(DTO, 'utf8').matchAll(/@MaxLength\((\d+)\) (\w+)\?/g)].map((m) => [m[2], Number(m[1])]));
    expect(Object.keys(dto)).toHaveLength(10);
    expect(HISTORY_FIELD_LIMITS).toEqual(dto);
    await openHistory();
    for (const [label, count] of [['Motivo de consulta', '0 de 5.000 caracteres'], ['Observaciones clínicas', '0 de 15.000 caracteres']]) {
      expect(view.find('label', (_p, text) => text.startsWith(label) && text.includes(count))).toBeTruthy();
    }
  });

  it.each([
    ['un rechazo técnico', () => json({ message: ['property x should not exist'] }, 400), 'No se ha podido guardar la historia clínica.'],
    ['un motivo de la API', () => json({ message: 'El paciente está archivado' }, 400), 'El paciente está archivado.'],
    ['un corte de red', () => { throw new TypeError('Failed to fetch'); }, 'No hemos podido confirmar que se haya guardado.'],
  ])('si falla por %s, lo dice en español y conserva lo escrito', async (_name, answer, text) => {
    await openHistory();
    await write('Motivo de consulta', 'No se pierde');
    respond = answer as () => Response;
    await view.submit();
    expect(view.text()).toContain(text);
    expect(view.text()).toContain('Lo que has escrito sigue en pantalla');
    expect(view.text()).not.toMatch(/should not exist|Failed to fetch/);
    expect(area('Motivo de consulta').props.value).toBe('No se pierde');
    // Se ve junto a los dos botones de guardar, pero se anuncia una sola vez.
    expect(view.find('div', (p) => p.role === 'alert')).toBeTruthy();
    expect(view.find('div', (p) => p['aria-hidden'] === true && String(p.className).includes('agenda-error'))).toBeTruthy();
  });

  it('lo que se escribe mientras se guarda no lo pisa la respuesta', async () => {
    await openHistory();
    await write('Motivo de consulta', 'Primero');
    let release: (response: Response) => void = () => undefined;
    respond = () => new Promise<Response>((resolve) => { release = resolve; });
    await view.submit();
    await write('Medicación actual', 'Escrito mientras tanto');
    release(json({ ...SAVED, reasonForConsultation: 'Primero' }));
    await view.settle();
    expect(area('Medicación actual').props.value).toBe('Escrito mientras tanto');
    expect(area('Motivo de consulta').props.value).toBe('Primero');
    expect(view.text()).toContain('Cambios sin guardar');
  });
});
