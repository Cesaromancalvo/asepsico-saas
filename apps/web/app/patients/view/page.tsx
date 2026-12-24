'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Fragment, FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CurrentExceptionalAccessResponse } from '@asepsico/contracts';
import Sidebar from '@/components/Sidebar';
import ExceptionalAccessBanner from '@/components/ExceptionalAccessBanner';
import ExceptionalAccessDialog from '@/components/ExceptionalAccessDialog';
import ExceptionalRecordView from '@/components/ExceptionalRecordView';
import HistoryConflicts from '@/components/HistoryConflicts';
import LimitedTextarea from '@/components/LimitedTextarea';
import PatientAccessHistory from '@/components/PatientAccessHistory';
import { useOpeningReasonPrompt } from '@/components/OpeningReasonPicker';
import { api, ApiError } from '@/lib/api';
import { canManageProcess, changeProcessStatus, fetchConsultationReason, isAdminRole, isStaffWithProcessAccess, modalityLabel, processLabel, processTitle, therapistName, usePatientClinicalAccess, useViewer } from '@/lib/clinical';
import { HISTORY_FIELD_LIMITS, historyChanges, historyFields, historySaveError, isUnconfirmed, withoutFields, type HistoryBase, type HistoryField } from '@/lib/clinical-history';
import { conflictText, editConflict, fieldNames, isHistoryChanged, mergeHistory, type HistoryConflict, type HistoryConflicts as Conflicts, type MaybeSaved } from '@/lib/clinical-history-merge';
import { OpeningCancelled, withOpeningReason } from '@/lib/exceptional-access';
import { appHref, patientHref, prepareSessionHref, processHref, sessionHref, queryId } from '@/lib/routes';
import SessionOutcomePrompt, { usePendingOutcomeSessions } from '@/components/SessionOutcomePrompt';
import { isOwnSession, outcomeContext, outcomeEnabledForRecord, outcomeNotice, timelineSessionId } from '@/lib/session-outcome';
import { isTaskOverdue, OVERDUE_LABEL } from '@/lib/task-due';

type PatientStatus = 'ACTIVE' | 'PAUSED' | 'DISCHARGED' | 'ARCHIVED';
type GoalStatus = 'ACTIVE' | 'ACHIEVED' | 'PAUSED' | 'CANCELLED';
type TaskStatus = 'DRAFT' | 'PENDING' | 'IN_PROGRESS' | 'SUBMITTED' | 'CHANGES_REQUESTED' | 'COMPLETED' | 'CANCELLED';

type Session = { id:string; startsAt:string; endsAt:string; status:string; type:string; notes?:string|null };
// Vista general del paciente: el proceso llega sin título ni contenido clínico narrativo.
// A recepción (ASSISTANT) solo le llega el proceso ACTIVO con id, profesional y hasActiveProcess.
type ClinicalProcess = { id:string; status?:string; hasActiveProcess?:boolean; modality?:string|null; frequency?:string|null; startedAt?:string|null; therapist?:{ id:string; firstName?:string|null; lastName?:string|null }|null };
type Goal = { id:string; title:string; description?:string|null; status:GoalStatus; targetDate?:string|null; priority:number; updatedAt:string };
type Task = { id:string; title:string; instructions?:string|null; status:TaskStatus; dueDate?:string|null; completedAt?:string|null; patientFeedback?:string|null; clinicianNotes?:string|null; createdAt:string; updatedAt:string };
type Assessment = { id:string; scaleName:string; totalScore:number; severity:string; riskFlag:boolean; administeredAt:string };
type DocumentItem = { id:string; title:string; type:string; createdAt:string };
type TimelineEvent = { id:string; type:string; date:string; title:string; description?:string|null; status?:string|null; href?:string|null };

type Patient = {
  id:string; firstName:string; lastName:string; email?:string|null; phone?:string|null; birthDate?:string|null;
  status:PatientStatus; sessions:Session[]; clinicalProcesses:ClinicalProcess[];
  summary:{ processCount?:number; sessionCount:number; activeProcess:ClinicalProcess|null; lastSession:Session|null; nextSession:Session|null };
};

type ClinicalHistory = {
  patientId:string; reasonForConsultation:string|null; currentProblem:string|null; personalHistory:string|null;
  familyHistory:string|null; medicalHistory:string|null; currentMedication:string|null; primaryDiagnosis:string|null;
  riskFactors:string|null; protectiveFactors:string|null; clinicalObservations:string|null; updatedAt?:string|null;
};

const EMPTY_HISTORY: ClinicalHistory = {
  patientId:'', reasonForConsultation:'', currentProblem:'', personalHistory:'', familyHistory:'', medicalHistory:'',
  currentMedication:'', primaryDiagnosis:'', riskFactors:'', protectiveFactors:'', clinicalObservations:'', updatedAt:null,
};

const STATUS_LABEL: Record<PatientStatus,string> = { ACTIVE:'Activo', PAUSED:'Pausado', DISCHARGED:'Alta', ARCHIVED:'Archivado' };
const EVENT_LABEL: Record<string,string> = { SESSION:'Sesión', GOAL:'Objetivo', TASK:'Tarea', ASSESSMENT:'Escala', DOCUMENT:'Documento', HISTORY:'Historia', PROCESS:'Proceso', CONSENT:'Consentimiento', REPORT:'Informe', RESOURCE:'Recurso', PATIENT_CREATED:'Alta' };

/** Valor de una promesa resuelta, o el valor por defecto si falló (403 incluido). */
function settledOr<T>(result: PromiseSettledResult<T>, fallback: T): T {
  return result.status==='fulfilled'?result.value:fallback;
}

function formatDate(value?:string|null, includeTime=false) {
  if (!value) return 'Sin registrar';
  return new Intl.DateTimeFormat('es-ES',{ day:'2-digit', month:'short', year:'numeric', ...(includeTime?{hour:'2-digit',minute:'2-digit'}:{}) }).format(new Date(value));
}
function calculateAge(birthDate?:string|null) {
  if (!birthDate) return null;
  const today=new Date(); const birth=new Date(birthDate); let age=today.getFullYear()-birth.getFullYear();
  const month=today.getMonth()-birth.getMonth(); if(month<0||(month===0&&today.getDate()<birth.getDate())) age-=1; return age;
}

// Una ficha por paciente: al cambiar el id se monta de nuevo, así que ni lo escrito ni una respuesta,
// un aviso o un error que lleguen tarde del paciente anterior pueden aparecer en el siguiente.
export default function PatientRecordPage(){
  const patientId = queryId(useSearchParams().get('id'));
  return <Fragment key={patientId}><PatientRecord patientId={patientId}/></Fragment>;
}

function PatientRecord({patientId}:{patientId:string}){
  const [patient,setPatient]=useState<Patient|null>(null);
  const [history,setHistory]=useState<ClinicalHistory>(EMPTY_HISTORY);
  const historyRef=useRef(history); historyRef.current=history;
  // La historia solo se puede escribir y guardar cuando ha cargado; `historyBase` es lo último cargado o
  // guardado, y solo se envía lo que cambia respecto a ello.
  const [historyState,setHistoryState]=useState<'loading'|'ready'|'error'>('loading');
  const historyBase=useRef<HistoryBase>({});
  // La versión de `historyBase`, tal cual la dio la API (null si no había historia): se envía al guardar para
  // que no se pise lo que haya guardado otra persona. `maybeSaved`, lo enviado sin confirmar.
  const historyVersion=useRef<string|null>(null);
  const maybeSaved=useRef<MaybeSaved>({});
  const [historyStale,setHistoryStale]=useState<''|'pending'|'loading'>('');
  const [conflicts,setConflicts]=useState<Conflicts>({});
  // Tras cargar la versión actual el botón pulsado desaparece: el foco va al aviso (o a los campos por elegir).
  const [merges,setMerges]=useState(0); const saveStateRef=useRef<HTMLDivElement>(null);
  useEffect(()=>{ if(merges&&!Object.keys(conflicts).length) saveStateRef.current?.focus(); },[merges]);
  const clinicalRun=useRef(0);
  const [historyError,setHistoryError]=useState('');
  const [goals,setGoals]=useState<Goal[]>([]);
  const [tasks,setTasks]=useState<Task[]>([]);
  const [assessments,setAssessments]=useState<Assessment[]>([]);
  const [documents,setDocuments]=useState<DocumentItem[]>([]);
  const [timeline,setTimeline]=useState<TimelineEvent[]>([]);
  const [view,setView]=useState<'overview'|'history'>('overview');
  const viewer=useViewer();
  // Lo que la API deja leer de este paciente (canReadClinical de sus procesos). Un ASSISTANT no
  // entra en el módulo de procesos: no se le pregunta a la API para no generar denegaciones.
  const {access,reload:reloadAccess}=usePatientClinicalAccess(patientId,viewer!==null&&isStaffWithProcessAccess(viewer.role));
  const [processBusy,setProcessBusy]=useState(false);
  // Motivo de consulta del paciente (endpoint con control clínico); solo se usa como placeholder.
  const [consultationReason,setConsultationReason]=useState<string|null>(null);
  const [loading,setLoading]=useState(true); const [saving,setSaving]=useState(false); const [error,setError]=useState(''); const [savedMessage,setSavedMessage]=useState('');

  // La parte clínica (historia, objetivos, tareas, escalas...) solo se pide si la API indica que el
  // usuario TRATA a este paciente (proceso ACTIVO). Si aun así responde 403, se toleran y la
  // ficha muestra solo los datos administrativos en lugar de romper la página entera.
  const [clinicalDenied,setClinicalDenied]=useState(false);
  const showClinical=access.treating&&!clinicalDenied;
  // «¿Se hizo esta sesión?» en la línea temporal: solo con la ficha clínica (no con acceso excepcional).
  const pendingOutcomes=usePendingOutcomeSessions(patientId,viewer,outcomeEnabledForRecord(access,clinicalDenied));
  const [outcomeMessage,setOutcomeMessage]=useState('');

  // Acceso excepcional (docs/producto/acceso-excepcional.md). Solo se pregunta a la API por
  // OWNER/ADMIN que no tratan al paciente: decide ella si puede pedirlo, con qué motivos y si
  // hay uno vigente en ESTA sesión. A nadie más se le enseña ni se le pide nada.
  const isAdmin=isAdminRole(viewer?.role);
  const [exceptional,setExceptional]=useState<CurrentExceptionalAccessResponse|null>(null);
  const [exceptionalLoaded,setExceptionalLoaded]=useState(false);
  const [exceptionalVersion,setExceptionalVersion]=useState(0);
  const [exceptionalDialog,setExceptionalDialog]=useState(false);
  const reloadExceptional=useCallback(()=>setExceptionalVersion(v=>v+1),[]);
  const askExceptional=isAdmin&&access.state==='ready'&&!access.treating;
  useEffect(()=>{
    if(!patientId||!askExceptional){ setExceptional(null); setExceptionalLoaded(true); return; }
    let cancelled=false;
    api<CurrentExceptionalAccessResponse>(`/patients/${patientId}/exceptional-access/current`)
      .then(value=>{ if(!cancelled) setExceptional(value); })
      .catch(()=>{ if(!cancelled) setExceptional(null); })
      .finally(()=>{ if(!cancelled) setExceptionalLoaded(true); });
    return ()=>{ cancelled=true; };
  },[patientId,askExceptional,exceptionalVersion]);
  const exceptionalActive=exceptional?.active??null;
  const showExceptional=Boolean(exceptionalActive)&&!clinicalDenied;
  const canRequestExceptional=Boolean(exceptional?.canRequest&&exceptional.allowedReasons.length>0)&&access.processes.length>0;
  // Autor (profesional) de algún proceso del paciente: ve "Accesos de otras personas" (CA3.2).
  const isAuthor=Boolean(viewer?.isClinician&&viewer.userId&&access.processes.some(process=>process.therapistId===viewer.userId));
  const titular=access.processes.find(process=>process.status==='ACTIVE')?.therapist??access.processes[0]?.therapist??null;
  const accessResolved=(access.state!=='loading'||(viewer!==null&&!isStaffWithProcessAccess(viewer.role)))&&(!askExceptional||exceptionalLoaded);
  const { ask:askOpeningReason, dialog:openingReasonDialog }=useOpeningReasonPrompt('Reactivar proceso');
  const clinicalLoadedFor=useRef<string>('');

  async function load(){
    try{
      setLoading(true); setError('');
      setPatient(await api<Patient>(`/patients/${patientId}`));
    }catch(err){ setError(err instanceof Error?err.message:'No se pudo cargar la ficha del paciente'); }
    finally{ setLoading(false); }
  }
  function setHistoryVersion(base:HistoryBase,version:string|null){
    historyBase.current=base; historyVersion.current=version; maybeSaved.current={};
    setHistoryStale(''); setConflicts({});
  }
  function clearClinical(){
    clinicalRun.current+=1; setHistoryVersion({},null); setHistoryState('loading');
    setHistory(EMPTY_HISTORY); setGoals([]); setTasks([]); setAssessments([]); setDocuments([]); setTimeline([]);
  }
  async function loadClinical(){
    const run=clinicalRun.current+=1; setHistoryState('loading');
    const [historyRes,goalRes,taskRes,assessmentRes,documentRes,timelineRes]=await Promise.allSettled([
      api<ClinicalHistory>(`/patients/${patientId}/history`),
      api<Goal[]>(`/patients/${patientId}/goals`), api<Task[]>(`/patients/${patientId}/tasks`),
      api<Assessment[]>(`/patients/${patientId}/assessments`), api<DocumentItem[]>(`/patients/${patientId}/documents`),
      api<TimelineEvent[]>(`/patients/${patientId}/timeline`),
    ]);
    // Hay otra carga más reciente, o se ha cerrado el acceso mientras tanto: esta ya no vale.
    if(run!==clinicalRun.current) return;
    // La historia clínica es la referencia: sin permiso para leerla, se oculta toda la parte clínica.
    if(historyRes.status==='rejected'&&historyRes.reason instanceof ApiError&&[403,404].includes(historyRes.reason.status)){ setClinicalDenied(true); setView('overview'); return; }
    setClinicalDenied(false);
    if(historyRes.status==='fulfilled'){
      setHistoryVersion(historyFields(historyRes.value),historyRes.value.updatedAt??null);
      setHistory({...EMPTY_HISTORY,...historyRes.value,patientId}); setHistoryState('ready');
    }else setHistoryState('error');
    setGoals(settledOr(goalRes,[])); setTasks(settledOr(taskRes,[])); setAssessments(settledOr(assessmentRes,[]));
    setDocuments(settledOr(documentRes,[])); setTimeline(settledOr(timelineRes,[]));
  }
  useEffect(()=>{ if(patientId) load(); },[patientId]);
  // Se carga la parte clínica si trata al paciente o tiene un acceso excepcional vigente; al
  // cerrarse o vencer el acceso se borra de la pantalla (la API ya no la serviría).
  const clinicalKey=access.treating?'treating':exceptionalActive?`exceptional:${exceptionalActive.id}`:'';
  useEffect(()=>{
    if(!patientId) return;
    if(clinicalKey&&clinicalLoadedFor.current!==clinicalKey){ clinicalLoadedFor.current=clinicalKey; loadClinical(); }
    if(!clinicalKey&&clinicalLoadedFor.current){ clinicalLoadedFor.current=''; clearClinical(); setClinicalDenied(false); }
  },[patientId,clinicalKey]);
  useEffect(()=>{
    if(!access.treating||!patientId){ setConsultationReason(null); return; }
    let cancelled=false;
    fetchConsultationReason(patientId).then(reason=>{ if(!cancelled) setConsultationReason(reason); });
    return ()=>{ cancelled=true; };
  },[access.treating,patientId]);

  async function afterOutcome(message:string){
    setOutcomeMessage(message); const run=clinicalRun.current;
    const [timelineRes]=await Promise.allSettled([api<TimelineEvent[]>(`/patients/${patientId}/timeline`),pendingOutcomes.reload()]);
    if(timelineRes.status==='fulfilled'&&run===clinicalRun.current) setTimeline(timelineRes.value);
  }

  async function reactivate(processId:string){
    try{
      setProcessBusy(true); setError('');
      // H6: si otro profesional atendió después al paciente, la API pide el motivo (OWNER/ADMIN)
      // o explica que la reactivación la hace la dirección (THERAPIST).
      await withOpeningReason(code=>changeProcessStatus(processId,'ACTIVE',code),askOpeningReason);
      setSavedMessage('Proceso reactivado'); reloadAccess(); await load();
    }catch(err){ if(!(err instanceof OpeningCancelled)) setError(err instanceof Error?err.message:'No se pudo reactivar el proceso'); }
    finally{ setProcessBusy(false); }
  }

  const age=useMemo(()=>calculateAge(patient?.birthDate),[patient?.birthDate]);
  const activeGoals=useMemo(()=>goals.filter(goal=>goal.status==='ACTIVE').sort((a,b)=>a.priority-b.priority),[goals]);
  const pendingTasks=useMemo(()=>tasks.filter(task=>['PENDING','IN_PROGRESS','CHANGES_REQUESTED'].includes(task.status)).sort((a,b)=>{
    if(!a.dueDate) return 1; if(!b.dueDate) return -1; return new Date(a.dueDate).getTime()-new Date(b.dueDate).getTime();
  }),[tasks]);
  const deliveredTasks=useMemo(()=>tasks.filter(task=>task.status==='SUBMITTED'),[tasks]);
  const latestAssessment=assessments[0];
  const recentTimeline=timeline.slice(0,6);
  const nextAction=deliveredTasks[0]
    ? { title:'Revisar una tarea entregada', detail:deliveredTasks[0].title, href:patientHref(patientId, 'tasks'), cta:'Revisar tarea' }
    : pendingTasks[0]
      ? { title:'Seguimiento entre sesiones', detail:`${pendingTasks[0].title}${pendingTasks[0].dueDate?` · ${isTaskOverdue(pendingTasks[0])?'vencida desde el':'vence'} ${formatDate(pendingTasks[0].dueDate)}`:''}`, href:patientHref(patientId, 'tasks'), cta:'Abrir tareas' }
      : patient?.summary.nextSession
        ? { title:'Preparar la próxima sesión', detail:formatDate(patient.summary.nextSession.startsAt,true), href:prepareSessionHref(patient.summary.nextSession.id), cta:'Preparar sesión' }
        : { title:'Programar el siguiente paso', detail:'No hay una cita ni una tarea pendiente.', href:`/agenda?patientId=${patientId}`, cta:'Programar cita' };

  function updateField(field:HistoryField,value:string){
    setHistory(current=>({...current,[field]:value})); setSavedMessage('Cambios sin guardar');
    setConflicts(current=>current[field]?{...current,[field]:editConflict(current[field],value)}:current);
  }
  function chooseVersion(field:HistoryField,choice:NonNullable<HistoryConflict['choice']>){
    const conflict=conflicts[field]; if(!conflict) return;
    const chosen={...conflict,choice};
    setConflicts(current=>({...current,[field]:chosen})); setHistory(current=>({...current,[field]:conflictText(chosen)}));
    setHistoryError(''); setSavedMessage('Cambios sin guardar');
  }
  /** Solo al pulsar «Cargar la versión actual»: trae lo guardado y lo junta con lo escrito, sin guardar nada. */
  async function loadCurrentHistory(){
    if(historyStale!=='pending') return;
    const run=clinicalRun.current; setHistoryStale('loading');
    try{
      // En segundo plano: si la sesión ha caducado avisa, pero no se va a la entrada con lo escrito a medias.
      const current=await api<ClinicalHistory>(`/patients/${patientId}/history`,{},{background:true});
      if(run!==clinicalRun.current) return;
      const theirs=historyFields(current);
      const result=mergeHistory(historyBase.current,maybeSaved.current,historyFields(historyRef.current),theirs);
      setHistoryVersion(theirs,current.updatedAt??null);
      setHistory({...EMPTY_HISTORY,...current,...result.merged}); setHistoryError(''); setConflicts(result.conflicts); setMerges(count=>count+1);
      const news=result.updated.length?` Se ha actualizado con la versión guardada: ${fieldNames(result.updated)}.`:'';
      setSavedMessage(result.unsaved?`Lo que has escrito está sin guardar.${news} Revísalo y pulsa «Guardar».`:`Lo que habías escrito ya estaba guardado.${news}`);
    }catch(err){
      if(run!==clinicalRun.current) return;
      setHistoryStale('pending');
      setHistoryError(`No se ha podido cargar la versión actual. Lo que has escrito sigue en pantalla.${err instanceof ApiError&&err.status===401?' Inicia sesión en otra pestaña y vuelve a intentarlo.':''}`);
    }
  }
  async function saveHistory(event?:FormEvent){
    event?.preventDefault();
    if(historyState!=='ready'||saving||historyStale==='loading') return;
    const undecided=(Object.keys(conflicts) as HistoryField[]).filter(field=>!conflicts[field]?.choice);
    if(undecided.length){ setHistoryError(`Antes de guardar, elige qué versión se queda en ${fieldNames(undecided)}.`); return; }
    const sent=historyFields(history); const changes=historyChanges(historyBase.current,sent);
    if(!Object.keys(changes).length){ setHistoryError(''); setSavedMessage('No hay cambios que guardar'); return; }
    const run=clinicalRun.current;
    try{
      setSaving(true); setHistoryError('');
      const saved=await api<ClinicalHistory>(`/patients/${patientId}/history`,{method:'PATCH',body:JSON.stringify({...changes,expectedUpdatedAt:historyVersion.current})});
      if(run!==clinicalRun.current) return;
      const pending=historyChanges(sent,historyRef.current); // escrito mientras se guardaba
      setHistoryVersion(historyFields(saved),saved.updatedAt??null);
      setHistory({...EMPTY_HISTORY,...saved,...pending});
      if(Object.keys(pending).length){ setSavedMessage('Cambios sin guardar'); return; }
      setSavedMessage('Historia clínica guardada'); window.setTimeout(()=>setSavedMessage(current=>current==='Historia clínica guardada'?'':current),2500);
    }catch(err){
      if(run!==clinicalRun.current) return;
      // Ni se repite sola ni se envía sin la versión: se conserva lo escrito y se ofrece cargar la actual.
      if(isHistoryChanged(err)){ setHistoryStale('pending'); setHistoryError('La historia ha cambiado desde que la abriste y no se ha guardado. Lo que has escrito sigue en pantalla.'); return; }
      if(isUnconfirmed(err)){
        for(const field of Object.keys(changes) as HistoryField[]) maybeSaved.current[field]=[...(maybeSaved.current[field]??[historyBase.current[field]??null]),changes[field]??null];
        historyBase.current=withoutFields(historyBase.current,changes);
      }
      setHistoryError(historySaveError(err));
    }
    finally{ setSaving(false); }
  }

  if(loading||!viewer||!accessResolved) return <div className="app-layout"><Sidebar/><main className="patient-record-page"><div className="patient-record-loading">Cargando ficha unificada…</div></main></div>;
  if(!patient) return <div className="app-layout"><Sidebar/><main className="patient-record-page"><div className="agenda-error">{error||'Paciente no encontrado'}</div><Link href="/patients" className="button secondary">Volver a pacientes</Link></main></div>;

  // La API solo devuelve a un THERAPIST sus propias sesiones de este paciente (no las de otros
  // profesionales), así que el texto lo deja claro para no insinuar que no hay ninguna cita.
  const ownSessionsOnly=viewer.role==='THERAPIST';
  const nextSessionTitle=ownSessionsOnly?'Tu próxima sesión':'Próxima sesión';
  const nextSessionEmpty=ownSessionsOnly?'No tienes citas programadas con este paciente':'Sin cita prevista';

  // Procesos que el usuario puede reactivar: los suyos (solo lectura) o cualquiera si gestiona la consulta.
  const reactivable=access.processes.filter(process=>(process.status==='PAUSED'||process.status==='DISCHARGED')&&canManageProcess(viewer,process));
  const processList=access.processes.length>0?<section className="patient-record-card patient-unified-main-card" aria-labelledby="patient-processes-heading"><div className="patient-unified-card-heading"><div><span>Procesos</span><h2 id="patient-processes-heading">Procesos clínicos</h2></div></div><ul className="e1-list">{access.processes.map(process=>{
    const readOnlyRow=process.canReadClinical&&process.status!=='ACTIVE';
    return <li key={process.id} className="e1-row"><div><strong>{processTitle(process)}</strong><small>{therapistName(process.therapist)} · desde {formatDate(process.startedAt)}</small></div><div><span className={`e1-badge ${process.status==='ACTIVE'?'active':''}`}>{processLabel({status:process.status})}</span>{readOnlyRow&&<span className="e1-badge readonly">Solo lectura</span>}</div><div><Link href={processHref(patient.id, process.id)} className="button secondary" aria-label={`Abrir ${processTitle(process)}`}>Abrir</Link></div></li>;
  })}</ul></section>:null;

  const loadCurrent=historyStale?<div><button type="button" className="button secondary" disabled={historyStale==='loading'} onClick={()=>void loadCurrentHistory()}>{historyStale==='loading'?'Cargando…':'Cargar la versión actual'}</button></div>:null;
  const historyPending=historyState==='error'
    ?<div className="patient-record-card" role="alert"><p>No se ha podido cargar la historia clínica. Hasta que cargue no se puede escribir en ella.</p><button type="button" className="button secondary" onClick={()=>void loadClinical()}>Reintentar</button></div>
    :<div className="patient-record-loading" role="status">Cargando historia clínica…</div>;

  return <div className="app-layout"><Sidebar /><main className="patient-record-page patient-unified-page">
    <header className="patient-record-header patient-unified-header">
      <div>
        <Link href="/patients" className="patient-record-back">← Volver a pacientes</Link>
        <div className="patient-record-title-row"><div className="patient-record-avatar">{patient.firstName[0]}{patient.lastName[0]}</div><div>
          <div className="patient-record-kicker">Ficha unificada</div><h1>{patient.firstName} {patient.lastName}</h1>
          <div className="patient-record-meta"><span className={`patient-status patient-status-${patient.status.toLowerCase()}`}>{STATUS_LABEL[patient.status]}</span>{age!==null&&<span>{age} años</span>}{patient.email&&<span>{patient.email}</span>}{patient.phone&&<span>{patient.phone}</span>}</div>
        </div></div>
      </div>
      <div className="patient-record-actions"><Link href={`/agenda?patientId=${patient.id}`} className="button">Nueva cita</Link>{showClinical&&<Link href={patientHref(patient.id, 'tasks')} className="button secondary">Nueva tarea</Link>}</div>
    </header>

    {error&&<div className="agenda-error">{error}</div>}
    {showExceptional&&exceptionalActive&&<ExceptionalAccessBanner patientId={patient.id} access={exceptionalActive} onEnded={reloadExceptional}/>}
    {!showClinical&&!showExceptional&&canRequestExceptional&&<div className="e1-notice info xa-protected" role="note"><div><strong>Contenido clínico protegido</strong><p>{titular?`Este paciente lo atiende ${therapistName(titular)}.`:'Este paciente lo atiende otro profesional.'} Si necesitas consultar su historia por un motivo legítimo, puedes registrar un acceso excepcional: es de solo lectura, dura 8 horas y queda registrado.</p></div><div className="e1-notice-actions"><button type="button" className="button" onClick={()=>setExceptionalDialog(true)}>Registrar acceso excepcional</button></div></div>}
    {!showClinical&&!showExceptional&&access.readOnly&&<div className="e1-notice" role="note"><div><strong>Solo lectura</strong><p>Tu proceso con este paciente no está activo. Conservas la lectura de lo que registraste (procesos y sesiones), pero no puedes añadir contenido clínico.</p></div>{reactivable.length>0&&<div className="e1-notice-actions">{reactivable.map(process=><button key={process.id} type="button" className="button" disabled={processBusy} onClick={()=>reactivate(process.id)}>{process.status==='DISCHARGED'?'Reabrir proceso':'Reactivar proceso'}{reactivable.length>1?` (${processTitle(process)})`:''}</button>)}</div>}</div>}
    {!showClinical&&!showExceptional&&!access.readOnly&&!canRequestExceptional&&<div className="e1-notice info" role="note"><div><strong>Vista administrativa</strong><p>La información clínica de este paciente solo la ve el profesional que le atiende.</p></div></div>}
    {showClinical&&<nav className="patient-unified-tabs" aria-label="Secciones de la ficha"><button className={view==='overview'?'active':''} onClick={()=>setView('overview')}>Resumen y seguimiento</button><button className={view==='history'?'active':''} onClick={()=>setView('history')}>Historia clínica</button></nav>}

    {showExceptional&&exceptionalActive&&historyState!=='ready' ? historyPending : showExceptional&&exceptionalActive ? <ExceptionalRecordView patientId={patient.id} reasonCode={exceptionalActive.reasonCode} history={history} goals={goals} tasks={tasks} assessments={assessments} documents={documents} timeline={timeline} processes={access.processes}/> : !showClinical ? <div className="patient-unified-grid">
      <section className="patient-record-summary-grid patient-unified-summary">
        <article className="patient-summary-card"><span>{nextSessionTitle}</span><strong>{patient.summary.nextSession?formatDate(patient.summary.nextSession.startsAt,true):'Ninguna programada'}</strong><small>{patient.summary.nextSession?'Cita programada':nextSessionEmpty}</small></article>
        <article className="patient-summary-card"><span>{ownSessionsOnly?'Tus sesiones':'Sesiones'}</span><strong>{patient.summary.sessionCount}</strong><small>Última: {formatDate(patient.summary.lastSession?.startsAt)}</small></article>
        <article className="patient-summary-card"><span>Proceso actual</span><strong>{processLabel(patient.summary.activeProcess)}</strong><small>{isStaffWithProcessAccess(viewer.role)?(patient.summary.activeProcess?.frequency||'Frecuencia no definida'):(patient.summary.activeProcess?.therapist?therapistName(patient.summary.activeProcess.therapist):'Sin profesional asignado')}</small></article>
      </section>
      {processList}
      <aside className="patient-record-card patient-unified-side-card"><div className="patient-unified-card-heading"><div><span>Accesos rápidos</span><h2>Gestión administrativa</h2></div></div><div className="patient-quick-links"><Link href={`/agenda?patientId=${patient.id}`}><strong>Agenda</strong><span>Programar o mover citas</span></Link><Link href={patientHref(patient.id, 'portal')}><strong>Portal del paciente</strong><span>Acceso y comunicación</span></Link></div></aside>
    </div> : view==='overview' ? <>
      <section className="patient-next-action"><div><span>Siguiente acción recomendada</span><h2>{nextAction.title}</h2><p>{nextAction.detail}</p></div><Link href={nextAction.href} className="button">{nextAction.cta}</Link></section>

      <section className="patient-record-summary-grid patient-unified-summary">
        <article className="patient-summary-card"><span>{nextSessionTitle}</span><strong>{patient.summary.nextSession?formatDate(patient.summary.nextSession.startsAt,true):'Ninguna programada'}</strong><small>{patient.summary.nextSession?'Cita programada':nextSessionEmpty}</small></article>
        <article className="patient-summary-card"><span>Objetivos activos</span><strong>{activeGoals.length}</strong><small>{activeGoals[0]?.title||'Sin objetivos definidos'}</small></article>
        <article className="patient-summary-card"><span>Tareas abiertas</span><strong>{pendingTasks.length}</strong><small>{deliveredTasks.length?`${deliveredTasks.length} pendiente de revisión`:'Sin entregas por revisar'}</small></article>
        <article className="patient-summary-card"><span>Última escala</span><strong>{latestAssessment?`${latestAssessment.scaleName} · ${latestAssessment.totalScore}`:'Sin escalas'}</strong><small>{latestAssessment?.severity||'No hay evaluación registrada'}</small></article>
      </section>

      <div className="patient-unified-grid">
        <section className="patient-record-card patient-unified-main-card">
          <div className="patient-unified-card-heading"><div><span>Seguimiento terapéutico</span><h2>Qué está ocurriendo y qué sigue</h2></div><Link href={patientHref(patient.id, 'plan')}>Ver plan completo</Link></div>
          <div className="patient-followup-columns">
            <div><h3>Objetivos activos</h3>{activeGoals.slice(0,3).map(goal=><article key={goal.id} className="patient-compact-item"><div><strong>{goal.title}</strong><small>{goal.targetDate?`Objetivo: ${formatDate(goal.targetDate)}`:'Sin fecha objetivo'}</small></div><span className={`priority-dot priority-${goal.priority}`}>{goal.priority===1?'Alta':goal.priority===2?'Media':'Baja'}</span></article>)}{activeGoals.length===0&&<div className="patient-empty-compact"><p>No hay objetivos activos.</p><Link href={patientHref(patient.id, 'plan')}>Definir primer objetivo</Link></div>}</div>
            <div><h3>Tareas pendientes</h3>{pendingTasks.slice(0,3).map(task=>{const overdue=isTaskOverdue(task);return <article key={task.id} className="patient-compact-item"><div><strong>{task.title}</strong><small>{task.dueDate?`${overdue?'Venció':'Vence'} ${formatDate(task.dueDate)}`:'Sin fecha límite'}</small></div><span className={overdue?'task-overdue':undefined}>{overdue?OVERDUE_LABEL:task.status==='IN_PROGRESS'?'En curso':'Pendiente'}</span></article>})}{pendingTasks.length===0&&<div className="patient-empty-compact"><p>No hay tareas pendientes.</p><Link href={patientHref(patient.id, 'tasks')}>Asignar una tarea</Link></div>}</div>
          </div>
        </section>

        <aside className="patient-record-card patient-unified-side-card"><div className="patient-unified-card-heading"><div><span>Proceso actual</span><h2>{processLabel(patient.summary.activeProcess)}</h2></div></div><dl className="patient-process-details"><div><dt>Frecuencia</dt><dd>{patient.summary.activeProcess?.frequency||'No definida'}</dd></div><div><dt>Modalidad</dt><dd>{modalityLabel(patient.summary.activeProcess?.modality)||'No definida'}</dd></div><div><dt>Sesiones</dt><dd>{patient.summary.sessionCount}</dd></div><div><dt>Última sesión</dt><dd>{formatDate(patient.summary.lastSession?.startsAt)}</dd></div></dl>{patient.summary.activeProcess&&<Link href={processHref(patient.id, patient.summary.activeProcess.id)} className="button secondary patient-card-button">Abrir proceso</Link>}</aside>

        {processList}

        <section className="patient-record-card patient-unified-main-card"><div className="patient-unified-card-heading"><div><span>Actividad reciente</span><h2>Línea temporal clínica</h2></div><Link href={patientHref(patient.id, 'plan')}>Ver todo</Link></div>{outcomeMessage&&<p className="patient-save-state" role="status">{outcomeMessage}</p>}<div className="patient-mini-timeline">{recentTimeline.map(item=>{const pendingSession=pendingOutcomes.sessions.get(timelineSessionId(item)??'');return <article key={item.id}><span>{EVENT_LABEL[item.type]||'Evento'}</span><div><strong>{item.href?<Link href={appHref(item.href)}>{item.title}</Link>:item.title}</strong><small>{formatDate(item.date,true)}{item.description?` · ${item.description}`:''}</small></div>{pendingSession&&<SessionOutcomePrompt sessionId={pendingSession.id} context={outcomeContext(`${patient.firstName} ${patient.lastName}`,pendingSession.startsAt)} onClosed={status=>afterOutcome(outcomeNotice(status,isOwnSession(pendingSession,viewer)))}/>}</article>})}{recentTimeline.length===0&&<p>No hay actividad registrada.</p>}</div></section>

        <aside className="patient-record-card patient-unified-side-card"><div className="patient-unified-card-heading"><div><span>Accesos rápidos</span><h2>Áreas del paciente</h2></div></div><div className="patient-quick-links"><Link href={patientHref(patient.id, 'plan')}><strong>Plan y evolución</strong><span>{goals.length} objetivos · {timeline.length} eventos</span></Link><Link href={patientHref(patient.id, 'tasks')}><strong>Tareas</strong><span>{pendingTasks.length} abiertas</span></Link><Link href={patientHref(patient.id, 'assessments')}><strong>Escalas</strong><span>{assessments.length} registradas</span></Link><Link href={patientHref(patient.id, 'resources')} className="resource-link"><strong>Recursos terapéuticos</strong><span>Biblioteca y materiales compartidos</span></Link><Link href={`/messages?patientId=${patient.id}`}><strong>Mensajes</strong><span>Conversación estructurada con el paciente</span></Link><Link href={patientHref(patient.id, 'documents')}><strong>Documentos e informes</strong><span>{documents.length} documentos</span></Link><Link href={patientHref(patient.id, 'portal')}><strong>Portal del paciente</strong><span>Acceso y comunicación</span></Link></div></aside>
      </div>
    </> : historyState!=='ready' ? historyPending : <form className="patient-history-form patient-history-unified" onSubmit={saveHistory}>
      <div className="patient-history-toolbar"><div><span>Contenido profesional privado</span><h2>Historia clínica</h2><p>Esta información no se muestra al paciente.</p></div><button className="button" type="submit" disabled={saving||patient.status==='ARCHIVED'}>{saving?'Guardando…':'Guardar historia'}</button></div>
      {historyError&&<div className="agenda-error" role="alert">{historyError}</div>}
      {loadCurrent}
      {Object.keys(conflicts).length>0&&<HistoryConflicts conflicts={conflicts} onChoose={chooseVersion}/>}
      {savedMessage&&<div role="status" ref={saveStateRef} tabIndex={-1} className={`patient-save-state ${savedMessage.includes('sin guardar')?'is-pending':''}`}>{savedMessage}</div>}
      <section className="patient-record-card"><div className="patient-card-heading"><div><span>01</span><div><h2>Motivo y situación actual</h2><p>Demanda inicial, problema presentado y contexto actual.</p></div></div></div><div className="patient-form-grid"><label className="patient-field patient-field-full"><span>Motivo de consulta</span><LimitedTextarea value={history.reasonForConsultation??''} limit={HISTORY_FIELD_LIMITS.reasonForConsultation} onChange={e=>updateField('reasonForConsultation',e.target.value)} placeholder={consultationReason||'Describe el motivo principal de consulta…'}/></label><label className="patient-field patient-field-full"><span>Problema actual y evolución</span><LimitedTextarea className="is-large" value={history.currentProblem??''} limit={HISTORY_FIELD_LIMITS.currentProblem} onChange={e=>updateField('currentProblem',e.target.value)} placeholder="Inicio, evolución, desencadenantes, impacto y estrategias utilizadas…"/></label><label className="patient-field patient-field-full"><span>Diagnóstico o hipótesis clínica</span><LimitedTextarea value={history.primaryDiagnosis??''} limit={HISTORY_FIELD_LIMITS.primaryDiagnosis} onChange={e=>updateField('primaryDiagnosis',e.target.value)} placeholder="Diagnóstico principal, hipótesis de trabajo o formulación provisional…"/></label></div></section>
      <section className="patient-record-card"><div className="patient-card-heading"><div><span>02</span><div><h2>Antecedentes</h2><p>Información relevante para comprender el caso.</p></div></div></div><div className="patient-form-grid patient-form-grid-two"><label className="patient-field"><span>Antecedentes personales</span><LimitedTextarea className="is-large" value={history.personalHistory??''} limit={HISTORY_FIELD_LIMITS.personalHistory} onChange={e=>updateField('personalHistory',e.target.value)}/></label><label className="patient-field"><span>Antecedentes familiares</span><LimitedTextarea className="is-large" value={history.familyHistory??''} limit={HISTORY_FIELD_LIMITS.familyHistory} onChange={e=>updateField('familyHistory',e.target.value)}/></label><label className="patient-field"><span>Antecedentes médicos</span><LimitedTextarea value={history.medicalHistory??''} limit={HISTORY_FIELD_LIMITS.medicalHistory} onChange={e=>updateField('medicalHistory',e.target.value)}/></label><label className="patient-field"><span>Medicación actual</span><LimitedTextarea value={history.currentMedication??''} limit={HISTORY_FIELD_LIMITS.currentMedication} onChange={e=>updateField('currentMedication',e.target.value)}/></label></div></section>
      <section className="patient-record-card"><div className="patient-card-heading"><div><span>03</span><div><h2>Evaluación clínica</h2><p>Riesgos, recursos y observaciones profesionales.</p></div></div></div><div className="patient-form-grid patient-form-grid-two"><label className="patient-field"><span>Factores de riesgo</span><LimitedTextarea className="is-large" value={history.riskFactors??''} limit={HISTORY_FIELD_LIMITS.riskFactors} onChange={e=>updateField('riskFactors',e.target.value)}/></label><label className="patient-field"><span>Factores protectores</span><LimitedTextarea className="is-large" value={history.protectiveFactors??''} limit={HISTORY_FIELD_LIMITS.protectiveFactors} onChange={e=>updateField('protectiveFactors',e.target.value)}/></label><label className="patient-field patient-field-full"><span>Observaciones clínicas</span><LimitedTextarea className="is-xlarge" value={history.clinicalObservations??''} limit={HISTORY_FIELD_LIMITS.clinicalObservations} onChange={e=>updateField('clinicalObservations',e.target.value)}/></label></div></section>
      {/* El mismo aviso junto al botón de abajo: el de arriba queda fuera de la vista. Solo se anuncia uno. */}
      {historyError&&<div className="agenda-error" aria-hidden={true}>{historyError}</div>}
      {loadCurrent}
      <div className="patient-form-footer"><span>{savedMessage?<span aria-hidden={true}>{savedMessage} · </span>:null}Última actualización: {formatDate(history.updatedAt,true)}</span><button className="button" type="submit" disabled={saving||patient.status==='ARCHIVED'}>{saving?'Guardando…':'Guardar cambios'}</button></div>
    </form>}
    {isAuthor&&<PatientAccessHistory patientId={patient.id}/>}
    {isAdmin&&exceptional&&<ExceptionalAccessDialog open={exceptionalDialog} patientId={patient.id} role={viewer.role} allowedReasons={exceptional.allowedReasons} onClose={()=>setExceptionalDialog(false)} onRegistered={reloadExceptional}/>}
    {openingReasonDialog}
  </main></div>;
}
