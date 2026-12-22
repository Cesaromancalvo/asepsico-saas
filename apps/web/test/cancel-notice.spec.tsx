import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/* Al cancelar una cita futura se recuerda que el paciente no recibe ningún correo. Datos ficticios. */

const apiMock = jest.fn<(path: string, init?: RequestInit) => Promise<unknown>>();
jest.mock('../lib/api', () => {
  class ApiError extends Error {
    constructor(message: string, readonly status: number, readonly code?: string, readonly body: Record<string, unknown> = {}) { super(message); }
  }
  return { ApiError, apiErrorCode: () => undefined, api: (path: string, init?: RequestInit) => apiMock(path, init) };
});

import { ApiError } from '../lib/api';
import { changeProcessStatus } from '../lib/clinical';
import { CANCEL_PATIENT_NOTICE, cancelSessionQuestion, OUTCOME_OPTIONS } from '../lib/session-outcome';

const NOW = new Date('2027-01-11T09:00:00.000Z');
const confirmMock = jest.fn<(question: string) => boolean>();

beforeEach(() => { apiMock.mockReset(); confirmMock.mockReset(); (globalThis as { window?: unknown }).window = { confirm: confirmMock }; });
afterEach(() => { delete (globalThis as { window?: unknown }).window; });

describe('aviso al cancelar', () => {
  it('texto exacto', () => {
    expect(CANCEL_PATIENT_NOTICE).toBe('El paciente lo verá en su portal, si lo usa. No le enviamos ningún correo: avísale tú.');
  });

  it('agenda: en una cita futura sí; en una que ya ha empezado no (el portal no la avisa)', () => {
    expect(cancelSessionQuestion('Lucía Inventada', '10:00', '2027-01-14T09:00:00.000Z', NOW)).toBe(`¿Cancelar la sesión de Lucía Inventada a las 10:00?\n\n${CANCEL_PATIENT_NOTICE}`);
    expect(cancelSessionQuestion('Lucía Inventada', '09:00', '2027-01-11T08:00:00.000Z', NOW)).toBe('¿Cancelar la sesión de Lucía Inventada a las 09:00?');
    expect(readFileSync(join(__dirname, '..', 'app/agenda/page.tsx'), 'utf8')).toContain('cancelSessionQuestion(getPatientName(session)');
  });

  it('«¿Se hizo esta sesión?» solo sale en citas ya empezadas: no promete un aviso que no existe', () => {
    for (const option of OUTCOME_OPTIONS) expect(option.confirm ?? '').not.toContain('portal');
  });

  it('cerrar un proceso con citas futuras: lo dice, y sin aceptar no se cancela nada', async () => {
    apiMock.mockRejectedValue(new (ApiError as unknown as new (...args: unknown[]) => Error)('', 409, undefined, { code: 'PROCESS_HAS_FUTURE_SESSIONS', sessions: [{ startsAt: '2027-01-14T09:00:00.000Z' }] }));
    confirmMock.mockReturnValue(false);
    await expect(changeProcessStatus('p1', 'CLOSED')).rejects.toThrow('No se ha cambiado el estado');
    expect(confirmMock.mock.calls[0][0]).toContain(CANCEL_PATIENT_NOTICE);
    expect(apiMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    [1, /^Este proceso tiene 1 cita futura programada: [^¿]+\. ¿Cancelarla y continuar\?\n\n/],
    [2, /^Este proceso tiene 2 citas futuras programadas: [^¿]+\. ¿Cancelarlas y continuar\?\n\n/],
    [7, /^Este proceso tiene 7 citas futuras programadas: [^¿]+ y 2 más\. ¿Cancelarlas y continuar\?\n\n/],
  ])('cerrar un proceso con %i citas futuras: singular o plural correcto', async (total, expected) => {
    const sessions = Array.from({ length: total }, (_, i) => ({ startsAt: `2027-01-${14 + i}T09:00:00.000Z` }));
    apiMock.mockRejectedValue(new (ApiError as unknown as new (...args: unknown[]) => Error)('', 409, undefined, { code: 'PROCESS_HAS_FUTURE_SESSIONS', sessions }));
    confirmMock.mockReturnValue(false);
    await expect(changeProcessStatus('p1', 'CLOSED')).rejects.toThrow();
    expect(confirmMock.mock.calls[0][0]).toMatch(expected);
  });

  it('aceptar una petición de cancelación: el texto está en su confirmación', () => {
    const card = readFileSync(join(__dirname, '..', 'components/RequestCard.tsx'), 'utf8');
    expect(card.indexOf('{CANCEL_PATIENT_NOTICE}')).toBeGreaterThan(card.indexOf('confirmingCancel ? ('));
  });
});
