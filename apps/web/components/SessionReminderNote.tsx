'use client';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import type { SessionReminderPreview } from '@asepsico/contracts';
import { isAdminRole, isForbidden, type Viewer } from '../lib/clinical';
import { canSeeReminder, fetchReminderPreview, PATIENT_REMINDERS_PATH, reminderPreviewText } from '../lib/patient-reminders';
import { DEFAULT_TIME_ZONE, fetchWorkspaceTimeZone } from '../lib/reschedule';
import Icon from './Icon';

/** Solo la frase (sin red): lo que ve cada rol. No lleva nada clínico ni la dirección de email. */
export function ReminderNoteView({ preview, timeZone, admin }: { preview: SessionReminderPreview; timeZone: string; admin: boolean }) {
  const text = reminderPreviewText(preview, timeZone);
  if (!text) return null;
  return (
    <div className="pr-note">
      <Icon name="clock" size={18} />
      <div>
        <p><strong>Recordatorio por email.</strong> {text}</p>
        <p className="pr-note-small">
          Es solo una vista previa: en el espacio de prueba no se envía nada a pacientes.
          {admin && <> <Link href={PATIENT_REMINDERS_PATH} className="text-link">Ver recordatorios</Link></>}
        </p>
      </div>
    </div>
  );
}

type Props = {
  session: { id: string; startsAt: string; status?: string | null; therapistId?: string | null };
  viewer: Viewer | null;
};

/** M1 en el detalle de la cita: «Se enviaría el día X a las Y». Fuera del espacio de prueba no pinta nada. */
export default function SessionReminderNote({ session, viewer }: Props) {
  const [loaded, setLoaded] = useState<{ key: string; preview: SessionReminderPreview; timeZone: string } | null>(null);
  const [failedKey, setFailedKey] = useState('');
  const [attempt, setAttempt] = useState(0);
  const enabled = canSeeReminder(session, viewer);
  // Al mover la cita cambia la hora del recordatorio: se vuelve a preguntar.
  const key = `${session.id}|${session.startsAt}`;

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    setFailedKey('');
    Promise.all([fetchReminderPreview(session.id), fetchWorkspaceTimeZone()])
      .then(([preview, timeZone]) => { if (!cancelled) setLoaded({ key, preview, timeZone }); })
      .catch((err) => { if (!cancelled && !isForbidden(err)) setFailedKey(key); });
    return () => { cancelled = true; };
  }, [enabled, key, session.id, attempt]);

  if (!enabled) return null;
  if (failedKey === key) {
    return (
      <div className="pr-note" role="status">
        <Icon name="alert" size={18} />
        <p>No hemos podido comprobar el recordatorio de esta cita. <button type="button" className="text-link pr-inline-button" onClick={() => setAttempt((n) => n + 1)}>Reintentar</button></p>
      </div>
    );
  }
  if (loaded?.key !== key) return null;
  return <ReminderNoteView preview={loaded.preview} timeZone={loaded.timeZone || DEFAULT_TIME_ZONE} admin={isAdminRole(viewer?.role)} />;
}
