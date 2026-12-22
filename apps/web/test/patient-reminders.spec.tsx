import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import type { PatientRemindersSettings, SessionReminderPreview, SessionReminderPreviewStatus } from '@asepsico/contracts';

/* M1 · Recordatorios de cita (solo espacio de prueba). Datos ficticios. */

const apiMock = jest.fn<(path: string, init?: RequestInit) => Promise<unknown>>();
jest.mock('../lib/api', () => {
  class ApiError extends Error {
    constructor(message: string, readonly status: number, readonly code?: string) { super(message); }
  }
  return { api: (path: string, init?: RequestInit) => apiMock(path, init), ApiError, apiErrorCode: (e: { code?: string }) => e?.code };
});

import PatientRemindersPanel from '../components/PatientRemindersPanel';
import { ReminderNoteView } from '../components/SessionReminderNote';
import { ApiError } from '../lib/api';
import type { Viewer } from '../lib/clinical';
import {
  canSeeReminder, isPendingApproval, reminderPreviewText, sendReminderTestEmail, testEmailErrorMessage, testEmailResultText, updatePatientReminders,
} from '../lib/patient-reminders';

const TRIAL: PatientRemindersSettings = {
  availability: 'PREVIEW_ONLY', enabled: true, senderName: null, effectiveSenderName: 'Avisos de cita', hoursBefore: 24, rule: 'OPT_IN_ONLY',
  preview: { senderName: 'Avisos de cita', subject: 'Recordatorio de tu cita', previewLine: 'Hola, Lucía:', text: 'Hola, Lucía:\n<i>texto</i>' },
  testEmail: { available: true, dailyLimit: 3, remainingToday: 2, recipientMasked: 'l***@example.test' },
};
const noop = () => undefined;
const panel = (settings: PatientRemindersSettings) => renderToStaticMarkup(
  <PatientRemindersPanel settings={settings} saving={false} sending={false} saveFeedback={null} testFeedback={null} onToggle={noop} onSaveSender={noop} onSendTest={noop} />,
);
const testButton = (html: string) => /<button type="button"[^>]*>Enviarme una prueba/.exec(html)?.[0] ?? '';

beforeEach(() => { apiMock.mockReset(); });

describe('pantalla en el espacio de prueba', () => {
  it('deja claro que a los pacientes no les llega nada, también encendido', () => {
    for (const enabled of [true, false]) {
      const html = panel({ ...TRIAL, enabled });
      expect(html).toContain('A tus pacientes no les llega nada');
      expect(html).toContain('No se envía ningún email a pacientes');
      expect(html).toContain('Solo a pacientes que han dicho que sí.');
    }
  });

  it('el email se pinta como texto y el destinatario va enmascarado', () => {
    const html = panel(TRIAL);
    expect(html).toContain('&lt;i&gt;texto&lt;/i&gt;');
    expect(html).toContain('l***@example.test');
    expect(html).toContain('Te quedan 2 pruebas hoy.');
    expect(testButton(html)).not.toContain('disabled');
  });

  it('sin pruebas hoy, o sin correo disponible, el botón se desactiva y se explica', () => {
    const none = panel({ ...TRIAL, testEmail: { ...TRIAL.testEmail, remainingToday: 0 } });
    expect(testButton(none)).toContain('disabled');
    expect(none).toContain('Ya te has mandado las 3 pruebas de hoy');
    const off = panel({ ...TRIAL, testEmail: { ...TRIAL.testEmail, available: false } });
    expect(testButton(off)).toContain('disabled');
    expect(off).toContain('Ahora mismo no se pueden mandar pruebas');
  });

  it('avisa si el nombre guardado no es neutro', () => {
    expect(panel({ ...TRIAL, senderName: 'Psicología Demo' })).toContain('se usaría «Avisos de cita»');
    expect(panel({ ...TRIAL, senderName: 'Consulta Demo', effectiveSenderName: 'Consulta Demo' })).not.toContain('se usaría');
  });
});

describe('fuera del espacio de prueba', () => {
  it('no ofrece interruptor, vista previa ni prueba', () => {
    const html = panel({ ...TRIAL, availability: 'PENDING_APPROVAL', enabled: false });
    expect(html).toContain('todavía no se pueden usar');
    expect(html).not.toMatch(/<input|<button|Así lo vería/);
  });

  it('reconoce el 409 por su código', () => {
    expect(isPendingApproval(new ApiError('x', 409, 'PATIENT_REMINDERS_PENDING_APPROVAL'))).toBe(true);
    expect(isPendingApproval(new ApiError('x', 409, 'TEST_EMAIL_UNAVAILABLE'))).toBe(false);
  });

  it('en la cita no se pinta nada', () => {
    const preview: SessionReminderPreview = { sessionId: 's', availability: 'PENDING_APPROVAL', status: 'PENDING_APPROVAL', wouldSendAt: null, sends: false };
    expect(renderToStaticMarkup(<ReminderNoteView preview={preview} timeZone="Europe/Madrid" admin />)).toBe('');
  });
});

describe('API', () => {
  it('la prueba no lleva destinatario ni ningún otro dato', async () => {
    apiMock.mockResolvedValue({});
    await sendReminderTestEmail();
    expect(apiMock).toHaveBeenCalledWith('/notifications/patient-reminders/test-email', { method: 'POST' });
  });

  it('guarda solo lo que cambia', async () => {
    apiMock.mockResolvedValue(TRIAL);
    await updatePatientReminders({ enabled: false });
    expect(JSON.parse(String(apiMock.mock.calls[0][1]?.body))).toEqual({ enabled: false });
  });

  it('mensajes de la prueba', () => {
    expect(testEmailErrorMessage(new ApiError('x', 429, 'TEST_EMAIL_DAILY_LIMIT'))).toMatch(/pruebas de hoy/);
    expect(testEmailErrorMessage(new ApiError('x', 409, 'TEST_EMAIL_UNAVAILABLE'))).toMatch(/Ahora mismo no podemos/);
    expect(testEmailResultText({ status: 'FAILED', remainingToday: 1, recipientMasked: 'l***@example.test' })).toMatch(/no ha salido/);
  });
});

describe('aviso en la cita', () => {
  const view = (status: SessionReminderPreviewStatus, wouldSendAt: string | null = null): SessionReminderPreview => ({ sessionId: 's', availability: 'PREVIEW_ONLY', status, wouldSendAt, sends: false });

  it('día y hora en la zona de la consulta, y siempre que no se envía nada', () => {
    const html = renderToStaticMarkup(<ReminderNoteView preview={view('WOULD_SEND', '2027-01-11T09:00:00.000Z')} timeZone="Atlantic/Canary" admin={false} />);
    expect(html).toMatch(/Se enviaría el lunes,? 11 de enero a las 0?9:00/);
    expect(html).toContain('no se envía nada a pacientes');
    expect(html).not.toContain('<a ');
    expect(reminderPreviewText(view('WOULD_SEND', '2027-01-11T09:00:00.000Z'), 'Europe/Madrid')).toContain('10:00');
  });

  it('explica por qué no se enviaría', () => {
    for (const status of ['WORKSPACE_OFF', 'NO_PATIENT_CONSENT', 'NO_EMAIL', 'TOO_LATE'] as const) expect(reminderPreviewText(view(status))).toBeTruthy();
    expect(reminderPreviewText(view('NOT_SCHEDULED'))).toBeNull();
  });

  it('se pregunta con el mismo criterio que la API', () => {
    const now = new Date('2027-01-10T00:00:00Z');
    const session = { status: 'SCHEDULED', startsAt: '2027-01-12T09:00:00Z', therapistId: 'u1' };
    const as = (role: string, userId = 'u2') => ({ role, userId } as Viewer);
    expect(canSeeReminder(session, as('ASSISTANT'), now)).toBe(true);
    expect(canSeeReminder(session, as('OWNER'), now)).toBe(true);
    expect(canSeeReminder(session, as('THERAPIST'), now)).toBe(false);
    expect(canSeeReminder(session, as('THERAPIST', 'u1'), now)).toBe(true);
    expect(canSeeReminder({ ...session, startsAt: '2027-01-09T09:00:00Z' }, as('OWNER'), now)).toBe(false);
    expect(canSeeReminder(session, null, now)).toBe(false);
  });
});

it('Avisos: el rótulo ya no va en mayúsculas', () => {
  const source = readFileSync(join(__dirname, '..', 'app/notifications/page.tsx'), 'utf8');
  expect(source).toContain('>Comunicaciones<');
  expect(source).not.toContain('COMUNICACIONES');
});
