'use client';
import { type FormEvent, useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import Link from 'next/link';
import type { PortalAccountContract, PreparePortalAccountBody } from '@asepsico/contracts';
import ActivationDialog, { type IssuedCode } from '@/components/ActivationDialog';
import PortalAccountCard, { accountOwner } from '@/components/PortalAccountCard';
import Sidebar from '@/components/Sidebar';
import { api, ApiError } from '@/lib/api';
import { isForbidden, isMfaSetupRequired } from '@/lib/clinical';
import { DEMO_HINT, useIsDemoEnvironment } from '@/lib/environment';
import { useLatestRequest } from '@/lib/latest-request';
import { changePortalEmail, disablePortalAccounts, issueActivationCode, listPortalAccounts, portalAccountError, preparePortalAccount } from '@/lib/portal-accounts';
import { patientHref, queryId } from '@/lib/routes';

type AccessMode = 'PATIENT_ONLY' | 'GUARDIAN_ONLY' | 'SHARED';

const MODE_LABELS: Record<AccessMode, string> = {
  PATIENT_ONLY: 'Solo el paciente',
  GUARDIAN_ONLY: 'Solo su tutor o tutores',
  SHARED: 'El paciente y su tutor o tutores',
};

export default function PatientPortalAdminPage() {
  const id = queryId(useSearchParams().get('id'));
  return (
    <div className="app-layout">
      <Sidebar />
      {/* `key`: al pasar a otro paciente no queda nada del anterior, y menos un código. */}
      {id && <PortalAccess key={id} id={id} />}
    </div>
  );
}

function PortalAccess({ id }: { id: string }) {
  const demo = useIsDemoEnvironment();
  const [state, setState] = useState<'loading' | 'ready' | 'error' | 'forbidden' | 'mfa'>('loading');
  const [accessMode, setAccessMode] = useState<AccessMode>('PATIENT_ONLY');
  const [accounts, setAccounts] = useState<PortalAccountContract[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [code, setCode] = useState<(IssuedCode & { owner: string }) | null>(null);
  const [confirmDisable, setConfirmDisable] = useState(false);
  const [patientEmail, setPatientEmail] = useState('');
  const [guardian, setGuardian] = useState({ name: '', relationship: '', email: '' });

  // Quien no trata al paciente puede recibir un 404 en vez de un 403: para él, la ficha no existe.
  const begin = useLatestRequest();
  async function load() {
    const isLatest = begin();
    try {
      const [patient, list] = await Promise.all([api<{ portalAccessMode?: AccessMode }>(`/patients/${id}`), listPortalAccounts(id)]);
      if (!isLatest()) return;
      setAccessMode(patient.portalAccessMode ?? 'PATIENT_ONLY');
      setAccounts(list);
      setState('ready');
    } catch (err) {
      if (!isLatest()) return;
      setState(isMfaSetupRequired(err) ? 'mfa' : isForbidden(err) || (err instanceof ApiError && err.status === 404) ? 'forbidden' : 'error');
    }
  }
  useEffect(() => { void load(); }, []);

  /** Hace un cambio y vuelve a pedir las cuentas, también si falla: pudo llegar o haber cambiado algo. Devuelve el error, o ''. */
  async function run<T>(change: () => Promise<T>, done: (result: T) => string, failed: string): Promise<string> {
    setBusy(true); setError(''); setMessage('');
    let failure = '';
    try {
      setMessage(done(await change()));
    } catch (err) {
      failure = portalAccountError(err, failed);
    }
    await load();
    setBusy(false);
    return failure;
  }
  /** Lo mismo, con el error arriba. Devuelve si ha ido bien. */
  async function runHere<T>(change: () => Promise<T>, done: (result: T) => string, failed: string): Promise<boolean> {
    const failure = await run(change, done, failed);
    setError(failure);
    return !failure;
  }

  const prepare = (body: PreparePortalAccountBody) => runHere(() => preparePortalAccount(id, body), (account) => (account.canIssueCode
    ? 'Cuenta preparada. Cuando estés con quien va a usarla, muéstrale el código.'
    : 'Cuenta preparada.'), 'No se ha podido preparar la cuenta. Revisa el correo.');

  async function preparePatient(event: FormEvent) {
    event.preventDefault();
    if (await prepare({ email: patientEmail.trim(), accessorType: 'PATIENT' })) setPatientEmail('');
  }
  async function prepareGuardian(event: FormEvent) {
    event.preventDefault();
    if (await prepare({ email: guardian.email.trim(), accessorType: 'GUARDIAN', guardianName: guardian.name.trim(), guardianRelationship: guardian.relationship.trim() })) {
      setGuardian({ name: '', relationship: '', email: '' });
    }
  }
  const prepareAgain = (account: PortalAccountContract) => prepare(account.accessorType === 'GUARDIAN'
    ? { email: account.email, accessorType: 'GUARDIAN', guardianName: account.guardianName ?? undefined, guardianRelationship: account.guardianRelationship ?? undefined }
    : { email: account.email, accessorType: 'PATIENT' });

  const issue = (account: PortalAccountContract) => run(() => issueActivationCode(id, account.id, { email: account.email }), (result) => {
    setCode({ ...result, patientId: id, email: account.email, owner: account.accessorType === 'GUARDIAN' ? account.guardianName ?? '' : 'el paciente' });
    return '';
  }, 'No se ha podido dar el código. Vuelve a intentarlo.');

  const changeEmail = (account: PortalAccountContract, email: string) => run(() => changePortalEmail(id, account.id, { email }),
    (next) => (next.status === 'PENDING' ? `Correo guardado. ${accountOwner(next)} necesita un código para entrar.` : 'Correo guardado.'), 'No se ha podido cambiar el correo. Revísalo.');

  const saveAccessMode = (mode: AccessMode) => runHere(() => api(`/patients/${id}`, { method: 'PATCH', body: JSON.stringify({ portalAccessMode: mode }) }),
    () => 'Modo de acceso actualizado.', 'No se ha podido actualizar el modo de acceso.');

  async function disableAll() {
    if (await runHere(() => disablePortalAccounts(id), () => 'Acceso desactivado. Nadie puede entrar ya en el portal de este paciente.', 'No se ha podido desactivar el acceso.')) setConfirmDisable(false);
  }

  const admits = (type: PortalAccountContract['accessorType']) => accessMode === 'SHARED' || accessMode === (type === 'PATIENT' ? 'PATIENT_ONLY' : 'GUARDIAN_ONLY');
  const hasOwnAccount = accounts.some((account) => account.accessorType === 'PATIENT');
  /** Lo dice la API en alguna cuenta. Sin cuentas no se sabe: se intenta y, si no puede, lo explica el error. */
  const notTreating = accounts.some((account) => account.codeBlockedReason === 'NOT_TREATING');

  return (
    <main className="patient-record-page">
      <Link href={patientHref(id)} className="patient-record-back">← Volver a la ficha</Link>
      <header className="patient-record-header">
        <div>
          <span className="eyebrow">Portal del paciente</span>
          <h1>Acceso al portal</h1>
          <p>El equipo prepara la cuenta y el profesional que atiende al paciente le da un código para que elija su contraseña. Nadie de la consulta la ve.</p>
        </div>
      </header>

      <div role="status" className={message ? 'patient-save-state' : 'bk-live'}>{message}</div>
      {error && <div className="agenda-error" role="alert">{error}</div>}

      {state === 'loading' && <p className="muted" role="status">Cargando el acceso al portal…</p>}
      {state === 'forbidden' && <section className="patient-card"><h2>No puedes ver este acceso</h2><p>Lo gestionan el profesional que atiende al paciente y el personal de administración de la consulta.</p></section>}
      {state === 'mfa' && <section className="patient-card"><h2>Activa la verificación en dos pasos</h2><p>Hace falta para gestionar el acceso de tus pacientes al portal.</p><Link className="button secondary" href="/settings/security">Ir a Mi cuenta</Link></section>}
      {state === 'error' && <section className="patient-card" role="alert"><p>No se ha podido cargar el acceso al portal.</p><button type="button" className="button secondary" onClick={() => { setState('loading'); void load(); }}>Reintentar</button></section>}

      {state === 'ready' && <>
        <section className="patient-card">
          <h2>Cuentas</h2>
          {accounts.length === 0
            ? <p className="muted">Este paciente todavía no tiene cuenta en el portal.</p>
            : <ul className="pa-list">{accounts.map((account) => (
              <PortalAccountCard key={account.id} account={account} busy={busy} onIssue={issue} onPrepareAgain={(a) => void prepareAgain(a)} onChangeEmail={changeEmail} />
            ))}</ul>}
        </section>

        {admits('PATIENT') && !hasOwnAccount && (
          <section className="patient-card">
            <h2>Preparar la cuenta del paciente</h2>
            <form className="document-form pa-form" onSubmit={preparePatient}>
              <label><span>Correo del paciente</span><input type="email" value={patientEmail} onChange={(e) => setPatientEmail(e.target.value)} required autoComplete="off" aria-describedby="portal-patient-email-hint" />
                <small id="portal-patient-email-hint">El suyo, no el de la consulta ni el de un familiar. Con él entrará en el portal.{demo && <span className="demo-hint"> {DEMO_HINT.portalEmail}</span>}</small></label>
              <button className="button primary" disabled={busy}>Preparar cuenta</button>
            </form>
          </section>
        )}

        {admits('GUARDIAN') && (
          <section className="patient-card">
            <h2>Preparar la cuenta de un tutor</h2>
            <p>Cada tutor tiene su cuenta, con un correo distinto.{!demo && ' Todavía no se pueden activar: puedes dejarla preparada.'}</p>
            <form className="document-form pa-form" onSubmit={prepareGuardian}>
              <label><span>Nombre del tutor</span><input type="text" value={guardian.name} onChange={(e) => setGuardian({ ...guardian, name: e.target.value })} required autoComplete="off" /></label>
              <label><span>Relación con el paciente</span><input type="text" placeholder="Madre, padre, tutor legal…" value={guardian.relationship} onChange={(e) => setGuardian({ ...guardian, relationship: e.target.value })} required autoComplete="off" /></label>
              <label><span>Correo del tutor</span><input type="email" value={guardian.email} onChange={(e) => setGuardian({ ...guardian, email: e.target.value })} required autoComplete="off" aria-describedby={demo ? 'portal-guardian-email-hint' : undefined} />{demo && <small id="portal-guardian-email-hint" className="demo-hint">{DEMO_HINT.portalEmail}</small>}</label>
              <button className="button primary" disabled={busy}>Preparar cuenta del tutor</button>
            </form>
          </section>
        )}

        <section className="patient-card">
          <h2>Quién puede tener cuenta</h2>
          <p id="portal-mode-hint">Lo decide el profesional que atiende al paciente, según su edad y madurez. Al cambiarlo, los códigos sin usar dejan de valer.</p>
          <label className="field">Modo de acceso
            <select value={accessMode} onChange={(e) => void saveAccessMode(e.target.value as AccessMode)} disabled={busy || notTreating} aria-describedby="portal-mode-hint">
              {(Object.keys(MODE_LABELS) as AccessMode[]).map((mode) => <option key={mode} value={mode}>{MODE_LABELS[mode]}</option>)}
            </select>
          </label>
        </section>

        {accounts.some((account) => account.status !== 'DISABLED') && (
          <section className="patient-card">
            <h2>Desactivar el acceso</h2>
            <p>Úsalo si pierde el móvil o crees que ha entrado otra persona. Corta al momento la cuenta del paciente y las de sus tutores, y anula los códigos sin usar.</p>
            {confirmDisable
              ? <div className="bk-inline-confirm" role="group" aria-label="Confirmar que se desactiva el acceso">
                <span>Nadie podrá entrar en el portal de este paciente. No se borra nada. Para volver a dar acceso hará falta un código, y desde ahora el correo solo podrá cambiarlo el profesional que le atiende: si está mal, corrígelo antes.</span>
                <button type="button" className="button danger" disabled={busy} onClick={() => void disableAll()}>Sí, desactivar</button>
                <button type="button" className="bk-link-button" onClick={() => setConfirmDisable(false)}>Volver</button>
              </div>
              : <button type="button" className="button secondary" disabled={busy} onClick={() => setConfirmDisable(true)}>Desactivar todo el acceso</button>}
          </section>
        )}
      </>}

      <ActivationDialog code={code} personName={code?.owner || undefined} context="Portal del paciente" onClose={() => { setCode(null); void load(); }} />
    </main>
  );
}
