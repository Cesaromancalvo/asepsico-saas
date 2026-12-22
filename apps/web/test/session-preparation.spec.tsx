import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import type { SessionPreparation } from '@asepsico/contracts';

/* M2 · «Preparar la sesión». Contenido clínico: datos 100 % ficticios. */

const apiMock = jest.fn<(path: string, init?: RequestInit) => Promise<unknown>>();
jest.mock('../lib/api', () => {
  class ApiError extends Error {
    constructor(message: string, readonly status: number, readonly code?: string) { super(message); }
  }
  return { api: (path: string, init?: RequestInit) => apiMock(path, init), ApiError, apiErrorCode: (e: { code?: string }) => e?.code };
});

import { PreparationContent, PreparationProblemView } from '../components/SessionPreparationPanel';
import { ApiError } from '../lib/api';
import type { Viewer } from '../lib/clinical';
import { patientMessagesHref, patientTaskHref, prepareSessionHref, sessionHref } from '../lib/routes';
import { canPrepareFromDay, fetchSessionPreparation, isEmptyPreparation, mayPrepare, preparationProblem, resolvePreparationAccess } from '../lib/session-preparation';

const S = 'csession0000000000000001';
const P = 'cpatient0000000000000001';
const T = 'ctask0000000000000000001';

const FULL: SessionPreparation = {
  session: { id: S, startsAt: '2027-01-12T09:00:00.000Z', endsAt: '2027-01-12T09:50:00.000Z', status: 'SCHEDULED', patient: { id: P, firstName: 'Lucía', lastName: 'Inventada' } },
  level: 'TREATING',
  readOnly: false,
  since: '2027-01-05T09:00:00.000Z',
  lastNote: { sessionId: 'csession0000000000000000', startsAt: '2027-01-05T09:00:00.000Z', excerpt: 'Nota <b>ficticia</b>', truncated: true, internalSummary: 'RESUMEN-INTERNO' },
  process: { id: 'cprocess0000000000000001', title: 'Proceso ficticio', status: 'ACTIVE', goals: 'OBJETIVOS-PROCESO', internalNotes: 'NOTAS-INTERNAS' },
  therapyGoals: [{ id: 'cgoal00000000000000000001', title: 'Dormir mejor', status: 'ACTIVE', priority: 1, targetDate: null }],
  tasks: [{ id: T, title: 'Registro de sueño', status: 'SUBMITTED', submittedAt: '2027-01-08T10:00:00.000Z', reviewedAt: null }],
  scales: [{ scaleCode: 'PHQ9', scaleName: 'PHQ-9', administeredAt: '2027-01-05T09:00:00.000Z', totalScore: 9, severity: 'Leve', riskFlag: false, previousTotalScore: 0, previousAdministeredAt: '2026-12-01T09:00:00.000Z' }],
  unreadMessages: 2,
};
const FORMER: SessionPreparation = {
  ...FULL, level: 'FORMER_AUTHOR', readOnly: true, process: { ...FULL.process!, status: 'PAUSED' }, therapyGoals: null, tasks: null, scales: null, unreadMessages: null,
};
const html = (data: SessionPreparation) => renderToStaticMarkup(<PreparationContent data={data} />);

beforeEach(() => { apiMock.mockReset(); });

describe('quién ve «Preparar»', () => {
  const viewer = { userId: 'u1', role: 'THERAPIST', isClinician: true } as Viewer;
  const session = { status: 'SCHEDULED', therapistId: 'u1', clinicalProcess: { modality: 'ONLINE' } };

  it('Mi jornada: cita propia, programada y con proceso', () => {
    expect(canPrepareFromDay(session, viewer)).toBe(true);
    expect(canPrepareFromDay({ ...session, therapistId: 'u2' }, viewer)).toBe(false);
    expect(canPrepareFromDay({ ...session, status: 'COMPLETED' }, viewer)).toBe(false);
    expect(canPrepareFromDay({ ...session, clinicalProcess: null }, viewer)).toBe(false);
    expect(canPrepareFromDay(session, { ...viewer, role: 'OWNER', isClinician: false })).toBe(false);
    expect(canPrepareFromDay(session, null)).toBe(false);
  });

  it('un solo camino: el enlace es el detalle de la cita con el panel abierto', () => {
    expect(prepareSessionHref(S)).toBe(`${sessionHref(S)}&preparar=1`);
  });
});

describe('detalle de la cita: solo quien trata al paciente o es autora', () => {
  const therapist = { userId: 'u1', role: 'THERAPIST', isClinician: true } as Viewer;
  const owner = { ...therapist, role: 'OWNER' } as Viewer;
  const own = { id: S, status: 'SCHEDULED', therapistId: 'u1', notes: null, patient: { id: P } };
  const foreign = { ...own, therapistId: 'u2' };
  const row = (status: string, canReadClinical: boolean) => ({ id: 'c1', patientId: P, therapistId: 'x', title: null, status, canReadClinical });
  /** Responde como la API: procesos del paciente y acceso excepcional vigente. */
  const given = (rows: unknown[] | Error, active: unknown = null) => apiMock.mockImplementation(async (path) => {
    if (path.startsWith('/clinical-processes?')) { if (rows instanceof Error) throw rows; return { data: rows }; }
    if (path === `/patients/${P}/exceptional-access/current`) { if (active instanceof Error) throw active; return { active }; }
    throw new Error(`Llamada inesperada: ${path}`);
  });
  const calls = () => apiMock.mock.calls.map(([path]) => path);

  it('trata al paciente: sí, también en la cita de otra profesional y aunque sea titular', async () => {
    given([row('ACTIVE', true)]);
    for (const session of [own, foreign]) for (const viewer of [therapist, owner]) {
      await expect(resolvePreparationAccess(session, viewer)).resolves.toBe('yes');
    }
    expect(calls().some((path) => path.includes('exceptional-access'))).toBe(false);
  });

  it('acceso excepcional vigente: llegan las notas, pero no se ofrece ni se pide la preparación', async () => {
    given([row('ACTIVE', false)], { id: 'xa1' });
    await expect(resolvePreparationAccess({ ...foreign, notes: 'nota ajena ficticia' }, owner)).resolves.toBe('no');
    await expect(resolvePreparationAccess({ ...foreign, notes: 'nota ajena ficticia' }, { ...owner, role: 'ADMIN' })).resolves.toBe('no');
    expect(calls().some((path) => path.includes('/preparation'))).toBe(false);
  });

  it('autora de un proceso no activo: su cita sí, la de otra no', async () => {
    given([row('PAUSED', true)]);
    await expect(resolvePreparationAccess(own, therapist)).resolves.toBe('yes');
    await expect(resolvePreparationAccess(own, owner)).resolves.toBe('yes');
    await expect(resolvePreparationAccess(foreign, therapist)).resolves.toBe('no');
  });

  it('autora y titular con un acceso excepcional abierto: la API lo deniega, no se ofrece', async () => {
    given([row('CLOSED', true)], { id: 'xa1' });
    await expect(resolvePreparationAccess(own, owner)).resolves.toBe('no');
  });

  it('si no se puede comprobar, no se ofrece', async () => {
    given(new Error('sin conexión'));
    await expect(resolvePreparationAccess(own, therapist)).resolves.toBe('error');
    given([row('PAUSED', true)], new Error('sin conexión'));
    await expect(resolvePreparationAccess(own, owner)).resolves.toBe('error');
  });

  it('sin notas, no programada o sin perfil clínico: no, y sin llamar a la API', async () => {
    const { notes: _notes, ...administrative } = own;
    expect(mayPrepare(administrative, owner)).toBe(false);
    await expect(resolvePreparationAccess(administrative, owner)).resolves.toBe('no');
    await expect(resolvePreparationAccess({ ...own, status: 'CANCELLED' }, therapist)).resolves.toBe('no');
    await expect(resolvePreparationAccess(own, { ...owner, isClinician: false })).resolves.toBe('no');
    await expect(resolvePreparationAccess(own, null)).resolves.toBe('no');
    expect(apiMock).not.toHaveBeenCalled();
  });

  it('la pantalla de la cita usa este criterio para el botón y para el panel', () => {
    const page = readFileSync(join(__dirname, '..', 'app/agenda/session/page.tsx'), 'utf8');
    expect(page).toContain('const canPrepare = preparation === "yes"');
    expect(page).toMatch(/\{canPrepare && !preparing && <button/);
    expect(page).toMatch(/\{canPrepare && preparing && \(\s*<SessionPreparationPanel/);
  });
});

describe('contenido', () => {
  it('enseña lo que devuelve la API, con sus enlaces', () => {
    const out = html(FULL);
    for (const text of ['RESUMEN-INTERNO', 'OBJETIVOS-PROCESO', 'NOTAS-INTERNAS', 'Dormir mejor', 'Registro de sueño', 'PHQ-9: 9', '2 mensajes sin leer', 'Leer la nota completa']) expect(out).toContain(text);
    // En los tests <Link> quita la barra final (trailingSlash solo se aplica en el build).
    const link = (href: string) => `href="${href.replace('/?', '?').replace(/&/g, '&amp;')}"`;
    expect(out).toContain(link(patientTaskHref(P, T)));
    expect(out).toContain(link(patientMessagesHref(P)));
    // Una puntuación anterior de 0 es un dato, no un hueco.
    expect(out).toContain('Antes: 0');
    expect(out).not.toContain('Solo lectura');
  });

  it('la nota se pinta como texto, no como HTML', () => {
    expect(html(FULL)).toContain('Nota &lt;b&gt;ficticia&lt;/b&gt;');
  });

  it('proceso en pausa o cerrado: solo lectura y sin insinuar lo que no llega', () => {
    const out = html(FORMER);
    expect(out).toContain('está en pausa');
    for (const text of ['Tareas entregadas', 'Últimas escalas', 'Mensajes', 'Objetivos del plan']) expect(out).not.toContain(text);
    expect(html({ ...FORMER, process: { ...FORMER.process!, status: 'CLOSED' } })).toContain('ya no está activo');
  });

  it('sin notas internas (no es la autora) no aparece ni el título del apartado', () => {
    const out = html({ ...FULL, lastNote: { ...FULL.lastNote!, internalSummary: null }, process: { ...FULL.process!, internalNotes: null } });
    expect(out).not.toMatch(/solo tú/);
  });

  it('vacío: lo dice y no deja apartados en blanco', () => {
    const empty: SessionPreparation = { ...FULL, since: null, lastNote: null, process: null, therapyGoals: [], tasks: [], scales: [], unreadMessages: 0 };
    expect(isEmptyPreparation(empty)).toBe(true);
    expect(html(empty)).toContain('Todavía no hay nada que repasar');
    expect(html({ ...empty, unreadMessages: 1 })).toContain('1 mensaje sin leer');
  });
});

describe('errores y privacidad', () => {
  it('403 y 404 sin «Reintentar»; lo demás, con él y sin el texto técnico', () => {
    const view = (err: unknown) => renderToStaticMarkup(<PreparationProblemView problem={preparationProblem(err)} onRetry={() => undefined} />);
    expect(view(new ApiError('No tienes acceso', 403))).not.toContain('Reintentar');
    expect(view(new ApiError('x', 404))).not.toContain('Reintentar');
    const generic = view(new ApiError('Internal server error', 500));
    expect(generic).toContain('Reintentar');
    expect(generic).not.toContain('Internal');
  });

  it('se pide sin caché del navegador', async () => {
    apiMock.mockResolvedValue(FULL);
    await fetchSessionPreparation(S);
    expect(apiMock).toHaveBeenCalledWith(`/sessions/${S}/preparation`, { cache: 'no-store' });
  });

  it('no guarda nada en el navegador, no escribe en la consola y no habla de IA', () => {
    for (const file of ['lib/session-preparation.ts', 'components/SessionPreparationPanel.tsx']) {
      const code = readFileSync(join(__dirname, '..', file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
      expect(code).not.toMatch(/localStorage|sessionStorage|indexedDB|console\.|dangerouslySetInnerHTML/);
      expect(code).not.toMatch(/\bIA\b|inteligencia artificial|autom[aá]tic/i);
    }
  });
});
