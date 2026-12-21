import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import type { StaffRole } from '@asepsico/contracts';

/* E1 · «Tres cosas para probar» en Mi jornada (arreglo 2). Datos ficticios; ningún paciente real. */

const apiMock = jest.fn<(path: string, init?: RequestInit) => Promise<unknown>>();
jest.mock('../lib/api', () => {
  class ApiError extends Error {
    body: Record<string, unknown> = {};
    constructor(message: string, readonly status: number, readonly code?: string) { super(message); }
  }
  return { api: (path: string, init?: RequestInit) => apiMock(path, init), ApiError, SESSION_EXPIRED: 'SESSION_EXPIRED' };
});
jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ href, children, ...rest }: { href: string; children: unknown }) => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const React = require('react');
    return React.createElement('a', { href, ...rest }, children);
  },
}));

import FirstStepsCard, { FIRST_STEPS_TEXT } from '../components/FirstStepsCard';
import { ApiError } from '../lib/api';
import {
  loadFirstSteps,
  redateSampleDataBeforeAgenda,
  safePortalQrUrl,
  SAMPLE_NOTICE_NO_REAL_DATA,
  toFirstStepsState,
} from '../lib/sample-data';

beforeEach(() => { apiMock.mockReset(); });

const NOT_OWNER: Array<StaffRole | null> = ['ADMIN', 'THERAPIST', 'ASSISTANT', null];

describe('lo decide el servidor y solo se pregunta como OWNER', () => {
  it('otros roles: ni first-steps ni redate', async () => {
    for (const role of NOT_OWNER) {
      expect(await loadFirstSteps(role)).toBeNull();
      expect(await redateSampleDataBeforeAgenda(role)).toBeNull();
    }
    expect(apiMock).not.toHaveBeenCalled();
  });

  it('OWNER: GET /sample-data/first-steps', async () => {
    apiMock.mockResolvedValue({ visible: true, steps: { agenda: true, taskReview: false, portal: false }, portalUrl: 'https://app.example.test/portal/login' });
    const state = await loadFirstSteps('OWNER');
    expect(apiMock).toHaveBeenCalledWith('/sample-data/first-steps', undefined);
    expect(state).toEqual({ steps: { agenda: true, taskReview: false, portal: false }, portalUrl: 'https://app.example.test/portal/login' });
  });

  it('visible=false, 404 fuera del E1 o un error: sin tarjeta («Primeros pasos» como siempre)', async () => {
    apiMock.mockResolvedValueOnce({ visible: false, steps: null, portalUrl: null });
    expect(await loadFirstSteps('OWNER')).toBeNull();
    apiMock.mockRejectedValueOnce(new ApiError('No encontrado', 404));
    expect(await loadFirstSteps('OWNER')).toBeNull();
    apiMock.mockRejectedValueOnce(new Error('red'));
    expect(await loadFirstSteps('OWNER')).toBeNull();
  });

  it('redate: POST sin cuerpo (el CSRF lo pone api()); un fallo no rompe la jornada', async () => {
    apiMock.mockResolvedValueOnce({ redated: true, shiftDays: 3, sessions: 12 });
    expect(await redateSampleDataBeforeAgenda('OWNER')).toEqual({ redated: true, shiftDays: 3, sessions: 12 });
    expect(apiMock).toHaveBeenCalledWith('/sample-data/redate', { method: 'POST' });
    apiMock.mockRejectedValueOnce(new ApiError('Prohibido', 403));
    expect(await redateSampleDataBeforeAgenda('OWNER')).toBeNull();
  });

  it('Mi jornada llama a redate ANTES de pedir /dashboard', () => {
    const source = readFileSync(join(__dirname, '..', 'app', 'page.tsx'), 'utf8');
    const redate = source.indexOf('await prepareSampleSpace()');
    const dashboard = source.indexOf("api<DashboardData>('/dashboard'),");
    expect(redate).toBeGreaterThan(-1);
    expect(dashboard).toBeGreaterThan(redate);
  });
});

describe('QR: solo la URL fija del portal', () => {
  it('rechaza parámetros, fragmentos, credenciales y esquemas raros', () => {
    expect(safePortalQrUrl('https://app.example.test/portal/login')).toBe('https://app.example.test/portal/login');
    expect(safePortalQrUrl('https://app.example.test/portal/login?token=abc')).toBeNull();
    expect(safePortalQrUrl('https://app.example.test/portal/login#pw')).toBeNull();
    expect(safePortalQrUrl('https://user:pass@app.example.test/portal/login')).toBeNull();
    expect(safePortalQrUrl('javascript:alert(1)')).toBeNull();
    expect(safePortalQrUrl(null)).toBeNull();
    expect(toFirstStepsState({ visible: true, steps: { agenda: false, taskReview: false, portal: false }, portalUrl: 'https://x.test/portal/login?e=a@b.c' })?.portalUrl).toBeNull();
  });
});

describe('tarjeta', () => {
  const state = { steps: { agenda: true, taskReview: false, portal: false }, portalUrl: 'https://app.example.test/portal/login' };

  it('tres pasos con su estado y el aviso de no meter datos reales', () => {
    const html = renderToStaticMarkup(<FirstStepsCard state={state} taskReviewHref="/patients/view/tasks/?id=demo&filtro=por-revisar" />);
    expect(html).toContain(FIRST_STEPS_TEXT.title);
    expect(html).toContain(FIRST_STEPS_TEXT.agenda.title);
    expect(html).toContain(FIRST_STEPS_TEXT.taskReview.title);
    expect(html).toContain(FIRST_STEPS_TEXT.portal.title);
    expect(html).toContain('1 de 3 hechas');
    expect(html).toContain(SAMPLE_NOTICE_NO_REAL_DATA);
    expect(html).toContain('href="/agenda"');
    expect(html).toContain('href="/patients/view/tasks/?id=demo&amp;filtro=por-revisar"');
    expect(html).toContain(FIRST_STEPS_TEXT.portal.action);
  });

  it('no pinta contraseña ni QR hasta pulsar, y no usa almacenamiento del navegador', () => {
    const html = renderToStaticMarkup(<FirstStepsCard state={state} taskReviewHref="/follow-up/revisar/" />);
    expect(html).not.toContain('<svg role="img"');
    const source = readFileSync(join(__dirname, '..', 'components', 'FirstStepsCard.tsx'), 'utf8');
    expect(source).not.toMatch(/localStorage|sessionStorage|indexedDB|document\.cookie/);
  });
});
