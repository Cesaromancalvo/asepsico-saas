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
let versions: unknown[];
let saves: number;
let respond: (() => Promise<Response> | Response) | null;
let view: ReturnType<typeof mount>;
/** Guarda como la API: textos recortados, vacíos a null y otra fecha. */
const store = (body: Record<string, unknown>) => {
  saves += 1;
  const clean = Object.fromEntries(Object.entries(body).map(([key, value]) => [key, String(value ?? '').trim() || null]));
  return (history = { ...SAVED, currentProblem: null, ...history, ...clean, updatedAt: `2027-01-06T09:00:00.00${saves}Z` });
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

beforeEach(() => {
  mockId = ID; load = null; history = NEVER_SAVED; patches = []; versions = []; saves = 0; respond = null;
  g.window = { location: { pathname: '/patients/view/', search: '' }, setTimeout: () => 0, clearTimeout: () => undefined, addEventListener: () => undefined, removeEventListener: () => undefined };
  g.document = { cookie: '' };
  g.fetch = async (url: string, init: RequestInit = {}) => {
    const path = url.replace(/^.*\/v1/, '');
    if (init.method === 'PATCH' && /^\/patients\/\w+\/history$/.test(path)) {
      const { expectedUpdatedAt, ...body } = JSON.parse(String(init.body)); patches.push(mockId === ID ? body : { para: path.split('/')[2], ...body });
      versions.push(expectedUpdatedAt);
      if (respond) return respond();
      if (expectedUpdatedAt !== history.updatedAt) return json({ statusCode: 409, code: 'CLINICAL_HISTORY_CHANGED', message: 'x' }, 409);
      // Igual que el ValidationPipe de la API (forbidNonWhitelisted).
      const unknown = Object.keys(body).filter((key) => !FIELDS.includes(key));
      return unknown.length ? json({ message: unknown.map((key) => `property ${key} should not exist`) }, 400) : json(store(body));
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

async function openHistory(stub?: (type: string) => unknown) {
  view = mount(<PatientRecordPage />, stub);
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

describe('la historia ha cambiado mientras se escribía (409)', () => {
  const load409 = async () => { view.find('button', (_p, text) => text === 'Cargar la versión actual').props.onClick(); await view.settle(); };
  const pick = async (field: string, label: string) => {
    const option = view.find('label', (_p, text) => text.startsWith(label));
    const radio = (option.children[0] as any).children[0];
    expect(radio.props.name).toBe(`conflict-${field}`);
    radio.props.onChange(); await view.settle();
  };
  /** Otra persona (u otra pestaña) guarda antes; aquí se cambia un campo y se intenta guardar. */
  async function clash(theirs: Record<string, unknown>, label: string, mine: string) {
    history = SAVED;
    await openHistory();
    store(theirs);
    await write(label, mine);
    await view.submit();
  }

  it('envía la fecha tal cual llegó, null si no había historia, y la nueva después de guardar', async () => {
    await openHistory();
    await write('Medicación actual', 'Una');
    await view.submit();
    const saved = history.updatedAt;
    await write('Medicación actual', 'Otra');
    await view.submit();
    expect(versions).toEqual([null, saved]);
  });

  it('conserva lo escrito, lo dice y ni repite el envío ni carga nada por su cuenta', async () => {
    let loads = 0;
    load = () => { loads += 1; return json(history); };
    await clash({ medicalHistory: 'De otra persona' }, 'Medicación actual', 'De aquí');
    expect(view.text()).toContain('no se ha guardado. Lo que has escrito sigue en pantalla');
    expect(area('Medicación actual').props.value).toBe('De aquí');
    expect([patches.length, loads, history.currentMedication]).toEqual([1, 1, null]);
  });

  it('campos distintos: los junta, dice cuál ha cambiado y pide revisar antes de guardar', async () => {
    await clash({ medicalHistory: 'De otra persona' }, 'Medicación actual', 'De aquí');
    await load409();
    expect(area('Antecedentes médicos').props.value).toBe('De otra persona');
    expect(area('Medicación actual').props.value).toBe('De aquí');
    expect(view.text()).toContain('sin guardar. Se ha actualizado con la versión guardada: «Antecedentes médicos». Revísalo');
    expect(patches).toHaveLength(1); // no guarda sola
    await view.submit();
    expect(patches[1]).toEqual({ currentMedication: 'De aquí' });
    expect(history).toMatchObject({ medicalHistory: 'De otra persona', currentMedication: 'De aquí', currentProblem: 'Texto anterior' });
  });

  it('mismo campo: enseña las dos versiones y no guarda hasta que se elige', async () => {
    await clash({ currentProblem: 'De otra persona' }, 'Problema actual', 'De aquí');
    await load409();
    expect(view.text()).toContain('Hay un campo con dos versiones');
    expect(view.text()).toContain('De otra persona');
    expect(area('Problema actual').props.value).toBe('De aquí');
    await view.submit();
    expect(patches).toHaveLength(1);
    expect(view.text()).toContain('elige qué versión se queda en «Problema actual y evolución»');
    await pick('currentProblem', 'Lo que has escrito tú');
    await view.submit();
    expect(history.currentProblem).toBe('De aquí');
    expect(view.text()).not.toContain('dos versiones');
  });

  it('elegir la guardada no envía nada y se puede volver atrás sin perder ningún texto', async () => {
    await clash({ currentProblem: 'De otra persona' }, 'Problema actual', 'De aquí');
    await load409();
    await pick('currentProblem', 'Lo que hay guardado ahora');
    expect(area('Problema actual').props.value).toBe('De otra persona');
    await write('Problema actual', 'De otra persona y de aquí'); // las junta a mano
    await pick('currentProblem', 'Lo que has escrito tú');
    expect(area('Problema actual').props.value).toBe('De aquí');
    await pick('currentProblem', 'Lo que hay guardado ahora');
    await view.submit();
    expect(patches).toHaveLength(1);
    await pick('currentProblem', 'Tu texto nuevo');
    await view.submit();
    expect(history.currentProblem).toBe('De otra persona y de aquí');
  });

  it('elegida una versión, si el texto se pasa del tope no se envía y sigue entero', async () => {
    let validity = '';
    const field = { setCustomValidity: (message: string) => { validity = message; } };
    history = SAVED;
    await openHistory((type) => (type === 'textarea' ? field : null));
    store({ currentProblem: 'De otra persona' });
    await write('Problema actual', 'De aquí');
    await view.submit();
    await load409();
    await pick('currentProblem', 'Lo que hay guardado ahora');
    const long = 'x'.repeat(HISTORY_FIELD_LIMITS.currentProblem + 3);
    // Todos los campos comparten el sustituto: se mira lo que dice el último en cambiar.
    await write('Problema actual', long);
    expect(validity).toContain('se pasa del límite');
    expect(area('Problema actual').props['aria-invalid']).toBe(true);
    // Con un campo no válido el navegador no llega a llamar a onSubmit, salvo que el formulario lleve noValidate.
    expect(view.find('form').props.noValidate).toBeUndefined();
    expect(patches).toHaveLength(1);
    expect(area('Problema actual').props.value).toBe(long);
    expect(view.text()).toContain('Sobran 3');
    await write('Problema actual', 'Más corto');
    expect(validity).toBe('');
    await view.submit();
    expect(history.currentProblem).toBe('Más corto');
  });

  it('un guardado que llegó sin confirmarse: al cargar se ve que ya estaba y se da por guardado', async () => {
    history = SAVED;
    await openHistory();
    await write('Problema actual', 'De aquí ');
    respond = () => { store({ currentProblem: 'De aquí ' }); throw new TypeError('Failed to fetch'); };
    await view.submit();
    respond = null;
    await view.submit();
    expect(view.text()).toContain('no se ha guardado');
    await load409();
    expect(view.text()).toContain('Lo que habías escrito ya estaba guardado.');
    expect(view.text()).not.toContain('dos versiones');
    await view.submit();
    expect(patches).toHaveLength(2);
    expect(view.text()).toContain('No hay cambios que guardar');
  });

  it('si después se siguió escribiendo, lo propio sin confirmar no cuenta como otra versión', async () => {
    history = SAVED;
    await openHistory();
    await write('Problema actual', 'Primero');
    respond = () => { store({ currentProblem: 'Primero' }); throw new TypeError('Failed to fetch'); };
    await view.submit();
    respond = null;
    await write('Problema actual', 'Primero y después');
    await view.submit();
    await load409();
    expect(view.text()).not.toContain('dos versiones');
    await view.submit();
    expect(history.currentProblem).toBe('Primero y después');
  });

  it('lo que se escribe mientras carga la versión actual no se pierde', async () => {
    await clash({ medicalHistory: 'De otra persona' }, 'Medicación actual', 'De aquí');
    let release: (response: Response) => void = () => undefined;
    load = () => new Promise<Response>((resolve) => { release = resolve; });
    await load409();
    await write('Factores de riesgo', 'Escrito mientras tanto');
    await view.submit(); // cargando: no se envía nada
    release(json(history));
    await view.settle();
    expect(area('Factores de riesgo').props.value).toBe('Escrito mientras tanto');
    expect(patches).toHaveLength(1);
  });

  it('si la versión actual no carga, lo dice, conserva lo escrito y se puede repetir', async () => {
    await clash({ medicalHistory: 'De otra persona' }, 'Medicación actual', 'De aquí');
    load = () => json({ message: 'x' }, 503);
    await load409();
    expect(view.text()).toContain('No se ha podido cargar la versión actual');
    expect(area('Medicación actual').props.value).toBe('De aquí');
    load = null;
    await load409();
    expect(area('Antecedentes médicos').props.value).toBe('De otra persona');
  });

  it('si vuelve a cambiar, se vuelve a ofrecer', async () => {
    await clash({ medicalHistory: 'Uno' }, 'Medicación actual', 'De aquí');
    await load409();
    store({ medicalHistory: 'Dos' });
    await view.submit();
    await load409();
    await view.submit();
    expect(history).toMatchObject({ medicalHistory: 'Dos', currentMedication: 'De aquí' });
  });
});
