'use client';
import { FormEvent, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { chargeStatusLabel } from '@/lib/billing';
import Icon, { EmptyState, IconName } from '@/components/Icon';
import UpcomingAppointments,{mentionsUpcoming,UPCOMING_APPOINTMENTS_ID} from '@/components/PortalAppointments';
import { useLogout } from '@/components/useLogout';
import PortalBooking from '@/components/PortalBooking';
import { PORTAL_SESSION_EVENT } from '@/lib/booking-client';
import { logoutPortal } from '@/lib/portal-logout';
import { formatShortDateTime } from '@/lib/date-format';
import { orConnectionError, readableMessage } from '@/lib/connection';
import { isCsrfRejection } from '@/lib/csrf';
import { announceLogout, csrfCookie, forgetOwner, noteOwner, portalOwner, sameOwner } from '@/lib/session-owner';
import { ALREADY_SENT, endAttempt, MAYBE_STALE, REPEAT_IS_SAFE, SAME_TEXT_SEEN, SAME_TEXT_SEEN_EARLIER, sameTextSeen, sendKeyHeader, type SendKeys } from '@/lib/send-key';

const TASK_STATUS:Record<PortalTask['status'],{label:string;tone:string}>={PENDING:{label:'Pendiente',tone:'chip-violet'},IN_PROGRESS:{label:'En curso',tone:'chip-blue'},SUBMITTED:{label:'Entregada para revisión',tone:'chip-amber'},CHANGES_REQUESTED:{label:'Tu profesional ha solicitado cambios',tone:'chip-amber'},COMPLETED:{label:'Completada',tone:'chip-green'}};
function CardTitle({icon,children}:{icon:IconName;children:React.ReactNode}){return <h2 className="portal-card-title"><span className="portal-card-icon"><Icon name={icon} size={18}/></span>{children}</h2>}

const API=process.env.NEXT_PUBLIC_API_URL||'http://localhost:4000/api/v1';
type NotificationItem={id:string;title:string;body:string;status:string;createdAt:string;actionUrl?:string};
type PortalMessage={id:string;senderType:'PROFESSIONAL'|'PATIENT';body:string;createdAt:string};
type PortalConversation={id:string;status:'OPEN'|'CLOSED'|'ARCHIVED';patientCanReply:boolean;messages:PortalMessage[]}|null;
type PortalTask={id:string;title:string;instructions?:string;status:'PENDING'|'IN_PROGRESS'|'SUBMITTED'|'CHANGES_REQUESTED'|'COMPLETED';dueDate?:string;patientFeedback?:string;reviewComment?:string;submittedAt?:string;completedAt?:string};
type Dashboard={accessorType?:string;patient:{id?:string;firstName:string;lastName:string};sessions:any[];tasks:PortalTask[];consents:any[];invoices:any[];resources:Array<{id:string;sharedAt:string;resource:{id:string;title:string;description?:string;type:'LINK'|'FILE';category:string;url?:string;fileName?:string}}> ;mustChangePassword:boolean};
const money=(c:number,cur='EUR')=>new Intl.NumberFormat('es-ES',{style:'currency',currency:cur}).format(c/100);
function csrf(){return decodeURIComponent(csrfCookie('portal')??'')}
async function readJson(response:Response,writing=true){const body=await response.json().catch(()=>({}));return response.ok?body:{...body,message:readableMessage(body.message,response.status,writing)}}
/**
 * Todo lo que se envía desde el portal. Si en este navegador ha entrado otro paciente, no sale (la página se
 * recarga); si no hay respuesta, se dice y lo escrito sigue en pantalla. Sin su cookie CSRF hay que volver a
 * entrar, como con la sesión caducada: se contesta 401.
 */
async function send(path:string,method:'POST'|'PATCH',body?:unknown,headers?:Record<string,string>):Promise<Response>{
 const failed=(message:string)=>new Response(JSON.stringify({message}),{status:503});
 let same:boolean;
 try{same=await sameOwner()}catch(e){return failed(e instanceof Error?e.message:'')}
 if(!same)return new Promise<never>(()=>undefined);
 try{const r=await fetch(`${API}${path}`,{method,credentials:'include',headers:{...(body?{'content-type':'application/json'}:{}),'x-csrf-token':csrf(),...headers},...(body?{body:JSON.stringify(body)}:{})});return await isCsrfRejection(r)?new Response('{}',{status:401}):r}
 catch{return failed('No hemos podido confirmar que se haya guardado. Lo que has escrito sigue en pantalla: comprueba tu conexión.')}
}

const PORTAL_SESSION_TYPE:Record<string,string>={INDIVIDUAL:'Individual',COUPLE:'Pareja',FAMILY:'Familiar',GROUP:'Grupal',FOLLOW_UP:'Seguimiento',ASSESSMENT:'Evaluación'};
export default function PortalPage(){
 const router=useRouter();
 const [data,setData]=useState<Dashboard|null>(null);
 const [items,setItems]=useState<NotificationItem[]>([]);
 const [conversation,setConversation]=useState<PortalConversation>(null);
 const [error,setError]=useState('');
 const [message,setMessage]=useState('');
 const [busy,setBusy]=useState(false);
 const sendKeys=useRef<SendKeys>(new Map());
 const messageBox=useRef<HTMLTextAreaElement>(null);
 /** Cómo ha ido el envío del mensaje: se lee junto a su botón. */
 const [sending,setSending]=useState<{tone:'info'|'error';text:string}|null>(null);
 const posting=useRef(false);
 /** La sesión ha dejado de valer con la página abierta (p. ej., otra contraseña): lo escrito sigue en pantalla, sin guardarse en el navegador. */
 const [expired,setExpired]=useState(false);
 const fail=(r:Response,text:string)=>r.status===401?setExpired(true):setError(text);

 /**
  * El hilo recién pedido. Si trae un mensaje igual al que quedó sin confirmar, se dice, pero ni se da por enviado ni
  * se vacía la caja ni se olvida su clave: puede ser de la otra cuenta (paciente o tutor), que sale igual en el hilo.
  */
 function showConversation(next:PortalConversation){
  const typed=sameTextSeen(sendKeys.current,'portal',next?.messages.filter(m=>m.senderType==='PATIENT')??[]);
  if(typed!==undefined){
   const now=messageBox.current?.value||typed;
   setSending({tone:'info',text:now===typed?SAME_TEXT_SEEN:SAME_TEXT_SEEN_EARLIER});
  }
  setConversation(next);
 }

 async function load(){
  const asked=csrfCookie('portal');
  const dashboard=await orConnectionError(fetch(`${API}/portal/dashboard`,{credentials:'include'}));
  if(dashboard.status===401){if(data)setExpired(true);else router.replace('/portal/login');return}
  const body=await readJson(dashboard,false);
  if(!dashboard.ok)throw new Error(body.message||'No se pudo cargar el portal');
  // Ha entrado otra persona: la página se recarga. Pedir su conversación la marcaría como leída.
  if(!noteOwner(portalOwner(body),asked,'portal'))return;
  setData(body);
  if(!body.mustChangePassword){
   const [notifications,messages]=await orConnectionError(Promise.all([
    fetch(`${API}/portal/notifications`,{credentials:'include'}),
    fetch(`${API}/portal/messages`,{credentials:'include'}),
   ]));
   if(notifications.ok)setItems(await orConnectionError(notifications.json()));
   if(messages.ok){try{showConversation(await messages.json())}catch{setConversation(null)}}
  }
 }
 /** Lo enviado ya está guardado: si no se puede actualizar la pantalla, se dice y nada más. */
 const reload=()=>load().catch(e=>setError(e.message));
 useEffect(()=>{void reload()},[]);
 useEffect(()=>{const on=()=>setExpired(true);window.addEventListener(PORTAL_SESSION_EVENT,on);return()=>window.removeEventListener(PORTAL_SESSION_EVENT,on)},[]);

 const portalLogout=useLogout(logoutPortal,()=>{announceLogout('portal');forgetOwner();router.replace('/portal/login')});
 async function changePassword(e:FormEvent<HTMLFormElement>){
  e.preventDefault();setBusy(true);setError('');
  const form=e.currentTarget;const fd=new FormData(form);const next=String(fd.get('newPassword')||'');
  if(next!==String(fd.get('confirmPassword')||'')){setError('Las nuevas contraseñas no coinciden');setBusy(false);return}
  const r=await send('/portal/password','PATCH',{currentPassword:fd.get('currentPassword'),newPassword:next});
  const body=await readJson(r);setBusy(false);
  if(!r.ok){fail(r,body.message||'No se pudo cambiar la contraseña');return}
  form.reset();setMessage('Contraseña actualizada correctamente.');await reload();
 }
 async function mark(id:string){
  const r=await send(`/portal/notifications/${id}/read`,'PATCH');
  if(r.status===401)setExpired(true);
  if(r.ok)setItems(x=>x.map(n=>n.id===id?{...n,status:'READ'}:n));
 }

 async function sendMessage(e:FormEvent<HTMLFormElement>){
  e.preventDefault();if(posting.current)return;
  const form=e.currentTarget;const typed=String(new FormData(form).get('body')||'');const body=typed.trim();
  if(!body)return;
  posting.current=true;setBusy(true);setError('');setMessage('');setSending(null);
  const shown=conversation?.messages??[];
  /** Se repite un envío sin confirmar con un mensaje igual ya a la vista: hay que saber si se guarda o es el de antes. */
  const seen=sameTextSeen(sendKeys.current,'portal',shown.filter(m=>m.senderType==='PATIENT'))!==undefined&&sendKeys.current.get('portal')?.text===body;
  const r=await send('/portal/messages','POST',{body},sendKeyHeader(sendKeys.current,'portal',body,shown));
  const result=await readJson(r);posting.current=false;setBusy(false);
  if(r.status>=500||(r.ok&&seen&&!result.id)){
   const unconfirmed=`No hemos podido confirmar el envío. ${REPEAT_IS_SAFE}`;
   endAttempt(sendKeys.current,'portal',typed);
   setSending({tone:'error',text:unconfirmed});
   // Se mira la conversación, solo si la sesión sigue siendo de la misma persona. Si no se puede, lo escrito sigue ahí.
   try{
    if(!await sameOwner())return; // la página se está recargando
    const thread=await fetch(`${API}/portal/messages`,{credentials:'include'});
    if(thread.status===401)setExpired(true);
    if(!thread.ok)throw new Error();
    showConversation(await thread.json());
   }catch{setSending({tone:'error',text:`${unconfirmed} ${MAYBE_STALE}`})}
   return;
  }
  if(!r.ok){endAttempt(sendKeys.current,'portal');if(r.status===401)setExpired(true);else setSending({tone:'error',text:result.message||'No se pudo enviar el mensaje'});return}
  sendKeys.current.delete('portal'); // confirmado: escribir otra vez lo mismo es otro mensaje
  // La API ha devuelto uno que ya se veía: no hay mensaje nuevo, y quien quería mandar otro igual tiene que saberlo.
  if(seen&&shown.some(m=>m.id===result.id)){setSending({tone:'info',text:ALREADY_SENT});return}
  if(!messageBox.current||messageBox.current.value===typed)form.reset(); // lo escrito mientras se enviaba no se borra
  setMessage('Mensaje enviado. Tu profesional lo revisará cuando corresponda.');await reload();
 }

 async function saveTask(task:PortalTask){
  const el=document.getElementById(`task-response-${task.id}`) as HTMLTextAreaElement|null;
  const patientFeedback=el?.value?.trim()||'';setBusy(true);setError('');setMessage('');
  const r=await send(`/portal/tasks/${task.id}/progress`,'PATCH',{patientFeedback});
  const body=await readJson(r);setBusy(false);if(!r.ok){fail(r,body.message||'No se pudo guardar el progreso');return false}setMessage('Progreso guardado. Puedes continuar más tarde.');await reload();return true;
 }
 async function submitTask(task:PortalTask){
  const el=document.getElementById(`task-response-${task.id}`) as HTMLTextAreaElement|null;
  if(el && el.value.trim()!==String(task.patientFeedback||'').trim()&&!await saveTask(task))return; // sin guardar la respuesta no se entrega
  setBusy(true);setError('');setMessage('');
  const r=await send(`/portal/tasks/${task.id}/submit`,'POST');const body=await readJson(r);setBusy(false);
  if(!r.ok){fail(r,body.message||'No se pudo entregar la tarea');return}setMessage('Tarea entregada. Tu profesional la revisará.');await reload();
 }

 const again=expired&&<div className="session-expired-banner" role="alert"><p><strong>Tienes que volver a entrar.</strong> Tu sesión se ha cerrado, pero lo que has escrito sigue en esta pantalla. Entra en otra pestaña y vuelve aquí para enviarlo.</p><div className="session-expired-actions"><a className="primary-action" href="/portal/login/" target="_blank" rel="noopener noreferrer">Volver a entrar<span className="sr-only"> (se abre en otra pestaña)</span></a><button type="button" className="search-action" onClick={()=>setExpired(false)}>Ya he entrado</button></div></div>;

 if(error&&!data)return <main className="portal-shell"><div className="agenda-error">{error}</div></main>;
 if(!data)return <main className="portal-shell"><p className="portal-loading" role="status">Cargando tu espacio…</p></main>;
 if(data.mustChangePassword)return <main className="portal-login">{portalLogout.notice}{again}<section><span className="eyebrow">Seguridad de la cuenta</span><h1>Cambia tu contraseña temporal</h1><p>Para continuar, crea una contraseña personal que solo tú conozcas.</p>{error&&<div className="agenda-error">{error}</div>}<form onSubmit={changePassword}><label>Contraseña temporal<input name="currentPassword" type="password" autoComplete="current-password" required/></label><label>Nueva contraseña<input name="newPassword" type="password" minLength={12} autoComplete="new-password" required/></label><label>Repite la nueva contraseña<input name="confirmPassword" type="password" minLength={12} autoComplete="new-password" required/></label><button className="button primary" disabled={busy}>{busy?'Guardando…':'Cambiar contraseña y continuar'}</button></form><button className="button secondary" onClick={portalLogout.start}>Cerrar sesión</button></section></main>;

 const unreadPortal=items.filter(n=>n.status!=='READ');
 return <main className="portal-shell">{portalLogout.notice}{again}<header className="portal-header"><div><span className="eyebrow">Portal del paciente</span><h1>Hola, {data.patient.firstName}</h1><p>Información práctica de tu proceso, sin notas clínicas internas.</p></div><button onClick={portalLogout.start} className="portal-logout"><Icon name="logout" size={18}/>Cerrar sesión</button></header>
 {error&&<div className="agenda-error">{error}</div>}{message&&<div className="patient-save-state">{message}</div>}
 {/* Avisos sin leer (p. ej. «Tu cita ha cambiado») arriba: en el móvil la tarjeta de notificaciones queda al final. */}
 {unreadPortal.length>0&&<a href="#notificaciones" className="portal-unread-notice" aria-label={`${unreadPortal.length===1?'Tienes 1 aviso nuevo':`Tienes ${unreadPortal.length} avisos nuevos`}: ${unreadPortal[0].title}. Ver notificaciones`}><span className="portal-unread-icon" aria-hidden="true"><Icon name="bell" size={18}/></span><span><strong>{unreadPortal[0].title}</strong><small>{unreadPortal[0].body}</small>{unreadPortal.length>1&&<small>y {unreadPortal.length-1} {unreadPortal.length===2?'aviso más':'avisos más'}</small>}</span><Icon name="chevronRight" size={18}/></a>}
 <section className="portal-grid"><UpcomingAppointments sessions={data.sessions} title={<CardTitle icon="calendar">Próximas citas</CardTitle>} typeLabel={type=>PORTAL_SESSION_TYPE[type]??'Sesión'}/>
 <PortalBooking/>
 <article className="portal-card portal-tasks"><CardTitle icon="clipboard">Tareas terapéuticas</CardTitle><p className="portal-card-intro">Este espacio sirve para trabajar entre sesiones. Una fecha es orientativa, no una penalización.</p>{data.tasks.map(t=><div className={`portal-item portal-task${['PENDING','IN_PROGRESS','CHANGES_REQUESTED'].includes(t.status)?' portal-task-open':''}`} key={t.id}><span className={`ui-chip ${TASK_STATUS[t.status]?.tone??'chip-neutral'}`}>{TASK_STATUS[t.status]?.label??'Completada'}</span><strong>{t.title}</strong><span>{t.instructions||'Sin instrucciones adicionales'}</span><small className="portal-task-date"><Icon name="clock" size={14}/>{t.dueDate?`Fecha orientativa: ${new Date(t.dueDate).toLocaleDateString('es-ES')}`:'Sin fecha límite'}</small>{t.reviewComment&&<div className="patient-save-state"><strong>Devolución de tu profesional</strong><p>{t.reviewComment}</p></div>}{['PENDING','IN_PROGRESS','CHANGES_REQUESTED'].includes(t.status)&&<><label className="field">Tu respuesta<textarea id={`task-response-${t.id}`} rows={5} maxLength={5000} defaultValue={t.patientFeedback||''} placeholder="Escribe aquí tu experiencia, registro o reflexión…"/></label><div className="patient-record-actions"><button className="button secondary" disabled={busy} onClick={()=>saveTask(t)}>Guardar progreso</button><button className="button primary" disabled={busy} onClick={()=>submitTask(t)}>Entregar para revisión</button></div></>}{t.status==='SUBMITTED'&&<p>La tarea está entregada. Podrás editarla de nuevo si tu profesional solicita cambios.</p>}{t.status==='COMPLETED'&&<p>Revisión completada por tu profesional.</p>}</div>)}{!data.tasks.length&&<EmptyState icon="checkCircle" title="No tienes tareas activas" compact>Si tu profesional te propone un ejercicio, lo verás aquí.</EmptyState>}</article>
 <article className="portal-card portal-messages"><CardTitle icon="message">Mensajes</CardTitle><p className="portal-card-intro">Canal asíncrono. No está destinado a urgencias ni garantiza respuesta inmediata.</p>{conversation?<><div className="portal-message-stream">{conversation.messages.map(m=><div key={m.id} className={`message-bubble${m.senderType==='PATIENT'?' professional':''}`}><span>{m.senderType==='PATIENT'?'Tú':'Tu profesional'}</span><p>{m.body}</p><small><time dateTime={m.createdAt}>{formatShortDateTime(m.createdAt)}</time></small></div>)}</div><form onSubmit={sendMessage} className="message-composer"><label className="field">Escribe un mensaje<textarea ref={messageBox} name="body" rows={3} maxLength={4000} required disabled={conversation.status!=='OPEN'||!conversation.patientCanReply}/></label>{sending&&(sending.tone==='info'?<p className="message-landed" role="status">{sending.text}</p>:<p className="agenda-error" role="alert">{sending.text}</p>)}<button className="button primary" disabled={busy||conversation.status!=='OPEN'||!conversation.patientCanReply}>{conversation.status!=='OPEN'||!conversation.patientCanReply?'Mensajería cerrada':busy?'Enviando…':'Enviar mensaje'}</button></form></>:<p>Tu profesional todavía no ha habilitado una conversación.</p>}</article>
 <article className="portal-card"><CardTitle icon="book">Recursos compartidos</CardTitle>{data.resources.map(s=><div className="portal-item" key={s.id}><strong>{s.resource.title}</strong><span>{s.resource.description||'Material compartido por tu profesional'}</span>{s.resource.url&&<a href={s.resource.url} target="_blank" rel="noreferrer">Abrir recurso</a>}{s.resource.type==='FILE'&&<small>{s.resource.fileName||'Archivo protegido'}</small>}</div>)}{!data.resources.length&&<EmptyState icon="book" title="No tienes recursos compartidos." compact />}</article>
 <article className="portal-card"><CardTitle icon="file">Consentimientos</CardTitle>{data.consents.map(c=><div className="portal-item" key={c.id}><strong>{c.title}</strong><span>{c.status}</span></div>)}{!data.consents.length&&<EmptyState icon="file" title="No hay consentimientos disponibles." compact />}</article>
 <article className="portal-card"><CardTitle icon="wallet">Pagos</CardTitle>{data.invoices.map(i=><div className="portal-item" key={i.id}><strong>{i.invoiceNumber} · {money(i.totalCents,i.currency)}</strong><span>{chargeStatusLabel(i.status)} · Pendiente {money(i.totalCents-i.paidCents,i.currency)}</span></div>)}{!data.invoices.length&&<EmptyState icon="wallet" title="No tienes pagos registrados." compact />}</article>
 <article className="portal-card portal-notifications" id="notificaciones"><CardTitle icon="bell">Notificaciones</CardTitle>{items.map(n=><div className="portal-item" key={n.id}><strong>{n.title}</strong><span>{n.body}</span>{mentionsUpcoming(n.body)&&<a href={`#${UPCOMING_APPOINTMENTS_ID}`}>Ver mis próximas citas</a>}<small>{new Date(n.createdAt).toLocaleString('es-ES',{dateStyle:'medium',timeStyle:'short'})}</small>{n.status!=='READ'&&<button className="button secondary" onClick={()=>mark(n.id)}>Marcar como leída</button>}</div>)}{!items.length&&<EmptyState icon="bell" title="No tienes notificaciones pendientes." compact />}</article>
 </section></main>}
