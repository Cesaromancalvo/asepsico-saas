'use client';
import { useEffect,useState } from 'react';
import { useRouter } from 'next/navigation';
import type { StaffAppointmentChange } from '@asepsico/contracts';
import { changeLabel, changeTone, noticeTarget, notifyStaffNotificationsChanged, openNotice, StaffNotification } from '../../lib/staff-notifications';
import Sidebar from '../../components/Sidebar';
import Link from 'next/link';
import { EmptyState } from '../../components/Icon';
import { formatClinicalAccessNotice, safeInternalPath } from '../../lib/exceptional-access';
import { api, ApiError } from '../../lib/api';
import { appHref } from '../../lib/routes';
import { isAdminRole, useViewer } from '../../lib/clinical';
import { PATIENT_REMINDERS_PATH } from '../../lib/patient-reminders';
import { useTrialSpace } from '../../lib/environment';
type N={id:string;type:string;title:string;body:string;actionUrl?:string;status:string;createdAt:string;readAt?:string|null;appointmentChange?:StaffAppointmentChange|null};
type Pref={appointmentReminders:boolean;taskReminders:boolean;consentReminders:boolean;invoiceReminders:boolean;emailEnabled:boolean;smsEnabled:boolean;reminderHoursBefore:number};
export default function NotificationsPage(){const router=useRouter();const viewer=useViewer();const trial=useTrialSpace();const [items,setItems]=useState<N[]>([]);const [pref,setPref]=useState<Pref|null>(null);const [message,setMessage]=useState('');
 async function load(){const [a,b]=await Promise.all([api<N[]>('/notifications'),api<Pref>('/notifications/preferences')]);setItems(a);setPref(b)}
 useEffect(()=>{load().catch(()=>setMessage('No se pudieron cargar los recordatorios'))},[]);
 // Solo los campos de UpdateNotificationPreferencesDto: la API devuelve la fila entera (id, fechas…) y rechaza que se la reenvíen.
 async function save(){if(!pref)return;const {appointmentReminders,taskReminders,consentReminders,invoiceReminders,emailEnabled,smsEnabled,reminderHoursBefore}=pref;
  try{
   await api('/notifications/preferences',{method:'PATCH',body:JSON.stringify({appointmentReminders,taskReminders,consentReminders,invoiceReminders,emailEnabled,smsEnabled,reminderHoursBefore})});
   setMessage('Preferencias guardadas');
  }catch{setMessage('No se han podido guardar los recordatorios. Tus cambios siguen en pantalla: vuelve a intentarlo.')}}
 async function mark(id:string){try{await api(`/notifications/${id}/read`,{method:'PATCH'})}catch{setMessage('No se ha podido marcar como leída. Vuelve a intentarlo.');return}
  setItems(x=>x.map(n=>n.id===id?{...n,status:'READ'}:n));notifyStaffNotificationsChanged()}
 async function process(){try{const b=await api<{created:number}>('/notifications/process-due',{method:'POST'});setMessage(`${b.created} recordatorios nuevos generados`);await load()}catch(e){setMessage(e instanceof ApiError&&e.message?e.message:'No se han podido procesar los recordatorios.')}}
 return <div className="app-layout"><Sidebar/><main className="dashboard"><header className="dashboard-header"><div><p className="eyebrow">Comunicaciones</p><h1>Notificaciones y recordatorios</h1><p className="dashboard-subtitle">Avisos operativos sin incluir notas clínicas ni diagnósticos.</p></div><button className="button" onClick={process}>Procesar pendientes</button></header>{message&&<p className="card notice-message" role="status">{message}</p>}
 <div className="grid"><section className="card"><h2>Bandeja</h2><div className="stack">{items.map(n=><article className="patient" key={n.id}><div>{n.appointmentChange?<span className={`ui-chip ${changeTone(n.appointmentChange.change)}`}>{changeLabel(n.appointmentChange)}</span>:<strong>{n.title}</strong>}<p className="muted">{n.type==='CLINICAL_ACCESS_NOTICE'?formatClinicalAccessNotice(n.body):n.body}</p>{n.type==='CLINICAL_ACCESS_NOTICE'&&safeInternalPath(n.actionUrl)&&<Link className="text-link xa-notice-link" href={appHref(safeInternalPath(n.actionUrl)!)}>{n.actionUrl!.startsWith('/settings/')?'Ir a accesos excepcionales':'Ver la ficha del paciente'}</Link>}{n.appointmentChange&&noticeTarget({appointmentChange:n.appointmentChange,actionUrl:n.actionUrl??null})&&<button type="button" className="text-link notice-agenda-link" onClick={()=>void openNotice(n as unknown as StaffNotification,(href)=>router.push(href))}>{noticeTarget({appointmentChange:n.appointmentChange,actionUrl:n.actionUrl??null})!.label}</button>}<small>{new Date(n.createdAt).toLocaleString('es-ES')}</small></div>{n.status!=='READ'&&<button className="button secondary" onClick={()=>mark(n.id)}>Marcar leída</button>}</article>)}{!items.length&&<EmptyState icon="bell" title="No hay notificaciones.">Cuando haya recordatorios o avisos operativos, aparecerán aquí.</EmptyState>}</div></section>
 <section className="card"><h2>Preferencias</h2>{pref&&<div className="stack">{([['appointmentReminders','Citas'],['taskReminders','Tareas'],['consentReminders','Consentimientos'],['invoiceReminders','Cobros'],['emailEnabled','Correo electrónico'],['smsEnabled','SMS']] as const).map(([k,l])=><label className="patient" key={k}><span>{l}</span><input type="checkbox" checked={Boolean(pref[k])} onChange={e=>setPref({...pref,[k]:e.target.checked})}/></label>)}<label className="field">Horas de antelación<input type="number" min="1" max="168" value={pref.reminderHoursBefore} onChange={e=>setPref({...pref,reminderHoursBefore:Number(e.target.value)})}/></label><button className="button" onClick={save}>Guardar preferencias</button></div>}{trial&&isAdminRole(viewer?.role)&&<p className="pr-from-notices"><Link className="text-link" href={PATIENT_REMINDERS_PATH}>Ver cómo sería el recordatorio de cita para pacientes</Link></p>}</section></div></main></div>}
