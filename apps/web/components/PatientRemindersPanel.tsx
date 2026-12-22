'use client';
import { useState, type FormEvent } from 'react';
import type { PatientRemindersSettings } from '@asepsico/contracts';
import { NOTHING_SENT_TEXT, NOTHING_SENT_TITLE, PENDING_TEXT, PENDING_TITLE, remainingText, SENDER_NAME_MAX } from '../lib/patient-reminders';

export type Feedback = { ok: boolean; text: string } | null;

type Props = {
  settings: PatientRemindersSettings;
  saving: boolean;
  sending: boolean;
  saveFeedback: Feedback;
  testFeedback: Feedback;
  onToggle: (enabled: boolean) => void;
  onSaveSender: (name: string) => void;
  onSendTest: () => void;
};

function FeedbackLine({ feedback }: { feedback: Feedback }) {
  // La región viva existe siempre: si se montara con el texto, algunos lectores no la leerían.
  return (
    <div aria-live="polite">
      {feedback && <p className={`pr-feedback ${feedback.ok ? 'is-ok' : 'is-error'}`}>{feedback.text}</p>}
    </div>
  );
}

/** Pantalla «Recordatorios de cita» (sin red). El email se pinta como TEXTO, nunca como HTML. */
export default function PatientRemindersPanel({ settings, saving, sending, saveFeedback, testFeedback, onToggle, onSaveSender, onSendTest }: Props) {
  const [sender, setSender] = useState(settings.senderName ?? '');

  // Fuera del espacio de prueba no se ofrece nada: ni interruptor, ni vista previa, ni prueba.
  if (settings.availability !== 'PREVIEW_ONLY') {
    return (
      <div className="e1-notice info" role="note">
        <div><strong>{PENDING_TITLE}</strong><p>{PENDING_TEXT}</p></div>
      </div>
    );
  }

  const { preview, testEmail } = settings;
  const replaced = Boolean(settings.senderName) && settings.senderName !== settings.effectiveSenderName;
  const testBlocked = !testEmail.available || testEmail.remainingToday <= 0;

  function submitSender(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    onSaveSender(sender.trim());
  }

  return (
    <>
      <div className="e1-notice info" role="note">
        <div><strong>{NOTHING_SENT_TITLE}</strong><p>{NOTHING_SENT_TEXT}</p></div>
      </div>

      <div className="pr-layout">
        <div>
          <section className="patient-card" aria-labelledby="pr-settings">
            <h2 id="pr-settings">Cómo funcionaría</h2>
            <label className="e1-switch ep-switch" htmlFor="pr-enabled">
              <input
                id="pr-enabled"
                type="checkbox"
                role="switch"
                checked={settings.enabled}
                aria-checked={settings.enabled}
                aria-describedby="pr-enabled-hint"
                disabled={saving}
                onChange={(event) => onToggle(event.target.checked)}
              />
              <span>Recordatorio {settings.hoursBefore} horas antes de la cita</span>
            </label>
            <p id="pr-enabled-hint" className="ep-hint">
              {settings.enabled
                ? 'Encendido. Al abrir una cita verás cuándo se enviaría.'
                : 'Apagado. Enciéndelo para ver en cada cita cuándo se enviaría.'}
            </p>
            <p className="ep-privacy pr-rule"><strong>Solo a pacientes que han dicho que sí.</strong> Esta regla no se puede cambiar.</p>

            <form className="pr-sender" onSubmit={submitSender}>
              <label className="field" htmlFor="pr-sender">Nombre que vería el paciente como remitente
                <input id="pr-sender" value={sender} maxLength={SENDER_NAME_MAX} autoComplete="off" placeholder="Avisos de cita" aria-describedby="pr-sender-hint" onChange={(event) => setSender(event.target.value)} />
              </label>
              <p id="pr-sender-hint" className="ep-hint">Mejor un nombre neutro, que no diga que es una consulta de psicología. Si lo dejas vacío, será «Avisos de cita».</p>
              {replaced && <p className="pr-replaced">«{settings.senderName}» da pistas sobre el tipo de consulta, así que se usaría «{settings.effectiveSenderName}».</p>}
              <button type="submit" className="button secondary" disabled={saving || sender.trim() === (settings.senderName ?? '')}>{saving ? 'Guardando…' : 'Guardar nombre'}</button>
            </form>
            <FeedbackLine feedback={saveFeedback} />
          </section>

          <section className="patient-card" aria-labelledby="pr-test">
            <h2 id="pr-test">Míralo en tu correo</h2>
            {testEmail.recipientMasked
              ? <p>Te mandamos el email de ejemplo a <strong>{testEmail.recipientMasked}</strong>, el correo de tu cuenta. A nadie más.</p>
              : <p>Tu cuenta no tiene un correo al que podamos mandar la prueba.</p>}
            <button type="button" className="button" aria-describedby="pr-test-hint" disabled={testBlocked || sending} onClick={onSendTest}>{sending ? 'Enviando…' : 'Enviarme una prueba'}</button>
            <p id="pr-test-hint" className="ep-hint pr-test-hint">
              {testEmail.available || testEmail.remainingToday <= 0 ? remainingText(testEmail) : 'Ahora mismo no se pueden mandar pruebas. Inténtalo más tarde.'}
            </p>
            <FeedbackLine feedback={testFeedback} />
          </section>
        </div>

        <section className="patient-card" aria-labelledby="pr-preview">
          <h2 id="pr-preview">Así lo vería el paciente</h2>
          <p className="ep-hint pr-preview-hint">Ejemplo con datos inventados.</p>
          <div className="pr-mail">
            <dl>
              <div><dt>De</dt><dd>{preview.senderName}</dd></div>
              <div><dt>Asunto</dt><dd>{preview.subject}</dd></div>
            </dl>
            <p className="pr-mail-body">{preview.text}</p>
          </div>
        </section>
      </div>
    </>
  );
}
