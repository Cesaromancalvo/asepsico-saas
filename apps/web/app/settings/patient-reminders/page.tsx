'use client';
import { useCallback, useEffect, useState } from 'react';
import Sidebar from '@/components/Sidebar';
import PatientRemindersPanel, { type Feedback } from '@/components/PatientRemindersPanel';
import { isAdminRole, useViewer } from '@/lib/clinical';
import {
  fetchPatientReminders, isDailyLimit, isPendingApproval, sendReminderTestEmail, settingsErrorMessage, testEmailErrorMessage, testEmailResultText,
  updatePatientReminders, type PatientRemindersSettings,
} from '@/lib/patient-reminders';

/**
 * M1 · Recordatorios de cita. Solo titular y administración. En el espacio de prueba: interruptor,
 * vista previa y prueba a su propio correo. Fuera de él, un aviso y nada que encender.
 */
export default function PatientRemindersPage() {
  const viewer = useViewer();
  const allowed = isAdminRole(viewer?.role);
  const [settings, setSettings] = useState<PatientRemindersSettings | null>(null);
  const [loadError, setLoadError] = useState('');
  const [saving, setSaving] = useState(false);
  const [sending, setSending] = useState(false);
  const [saveFeedback, setSaveFeedback] = useState<Feedback>(null);
  const [testFeedback, setTestFeedback] = useState<Feedback>(null);

  const load = useCallback(async () => {
    setLoadError('');
    try {
      setSettings(await fetchPatientReminders());
    } catch (err) {
      setLoadError(settingsErrorMessage(err, 'load'));
    }
  }, []);

  // A otros roles no se les pide nada a la API (evita un 403 auditado por visita).
  useEffect(() => { if (allowed) void load(); }, [allowed, load]);

  /** 409 PATIENT_REMINDERS_PENDING_APPROVAL: la función está apagada; se cambia al aviso sencillo. */
  function markPending() {
    setSettings((current) => (current ? { ...current, availability: 'PENDING_APPROVAL', enabled: false } : current));
  }

  async function save(body: { enabled: boolean } | { senderName: string | null }, done: string) {
    setSaving(true);
    setSaveFeedback(null);
    try {
      setSettings(await updatePatientReminders(body));
      setSaveFeedback({ ok: true, text: done });
    } catch (err) {
      if (isPendingApproval(err)) markPending();
      else setSaveFeedback({ ok: false, text: settingsErrorMessage(err, 'save') });
    } finally {
      setSaving(false);
    }
  }

  async function sendTest() {
    setSending(true);
    setTestFeedback(null);
    const setRemaining = (remainingToday: number) =>
      setSettings((current) => (current ? { ...current, testEmail: { ...current.testEmail, remainingToday } } : current));
    try {
      const result = await sendReminderTestEmail();
      setRemaining(result.remainingToday);
      setTestFeedback({ ok: result.status === 'SENT', text: testEmailResultText(result) });
    } catch (err) {
      if (isPendingApproval(err)) markPending();
      else {
        if (isDailyLimit(err)) setRemaining(0);
        setTestFeedback({ ok: false, text: testEmailErrorMessage(err) });
      }
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="app-layout">
      <Sidebar />
      <main className="patient-record-page">
        <header className="patient-record-header">
          <div>
            <span className="eyebrow">Consulta</span>
            <h1>Recordatorios de cita</h1>
            <p>Un email corto antes de la cita, para que no tengas que avisar a mano.</p>
          </div>
        </header>

        {viewer && !allowed ? (
          <div className="e1-notice info" role="note">
            <div><strong>Lo gestiona la titular</strong><p>Solo la titular o administración pueden ver y cambiar los recordatorios.</p></div>
          </div>
        ) : loadError ? (
          <section className="patient-card">
            <p className="error" role="alert">{loadError}</p>
            <button type="button" className="button secondary" onClick={() => void load()}>Reintentar</button>
          </section>
        ) : !settings ? (
          <section className="patient-card" aria-busy="true"><p role="status">Cargando los recordatorios…</p></section>
        ) : (
          <PatientRemindersPanel
            settings={settings}
            saving={saving}
            sending={sending}
            saveFeedback={saveFeedback}
            testFeedback={testFeedback}
            onToggle={(enabled) => void save({ enabled }, enabled
              ? 'Encendido en el espacio de prueba. No se envía nada a pacientes.'
              : 'Apagado.')}
            onSaveSender={(name) => void save({ senderName: name || null }, 'Nombre guardado.')}
            onSendTest={() => void sendTest()}
          />
        )}
      </main>
    </div>
  );
}
