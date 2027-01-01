/*
 * «Mi jornada con color»: cálculos puros de la pantalla (sin React ni red, para probarlos con Jest).
 * Solo metadatos de agenda y avisos: nada de motivo de consulta, notas ni títulos de proceso.
 */
import type { StaffAppointmentRequestContract } from '@asepsico/contracts';
import { modalityLabel, type Viewer } from './clinical';
import { appHref, patientTasksToReviewHref, queryId } from './routes';
import { isOwnSession } from './session-outcome';
import { sessionTypeLabel } from './session-type';

export type DaySession = {
  id: string;
  startsAt: string;
  endsAt: string;
  status: string;
  type?: string | null;
  therapistId?: string | null;
  patient: { id: string; firstName: string; lastName: string };
  clinicalProcess?: { modality: string } | null;
};

export type AttentionItem = { id: string; type: string; title: string; subtitle: string; href: string };

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const at = (iso: string) => new Date(iso).getTime();

/**
 * Saludo según la hora de Madrid (no la del navegador): días de 6:00 a 13:59, tardes de 14:00 a 20:59,
 * noches el resto. Sin nombre, sin coma colgando.
 */
export function greetingFor(firstName: string | null | undefined, now: Date): string {
  const hour = Number(new Intl.DateTimeFormat('es-ES', { hour: '2-digit', hourCycle: 'h23', timeZone: 'Europe/Madrid' }).format(now));
  const greeting = hour >= 6 && hour < 14 ? 'Buenos días' : hour >= 14 && hour < 21 ? 'Buenas tardes' : 'Buenas noches';
  const name = firstName?.trim();
  return name ? `${greeting}, ${name}` : greeting;
}

export function formatTime(iso: string): string {
  return new Intl.DateTimeFormat('es-ES', { hour: '2-digit', minute: '2-digit' }).format(new Date(iso));
}

export function fullName(person: { firstName: string; lastName: string }): string {
  return `${person.firstName} ${person.lastName}`.trim();
}

export function initialsOf(name: string): string {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]).join('').toUpperCase();
}

/** «Martes 12 de enero». */
export function longDay(now: Date): string {
  const text = new Intl.DateTimeFormat('es-ES', { weekday: 'long', day: 'numeric', month: 'long' }).format(now).replace(',', '');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** «Individual · 50 min» y, si no es presencial, «· Online»: lo habitual no se repite en cada fila. */
export function sessionDetail(session: DaySession): string {
  const minutes = Math.round((at(session.endsAt) - at(session.startsAt)) / 60_000);
  const modality = session.clinicalProcess?.modality;
  return [sessionTypeLabel(session.type), `${minutes}\u00a0min`, modality === 'IN_PERSON' ? null : modalityLabel(modality)].filter(Boolean).join(' · ');
}

/** «en 55 min», «en 3 h 20 min», «ahora». */
export function startsIn(iso: string, now: Date): string {
  const minutes = Math.max(0, Math.round((at(iso) - now.getTime()) / 60_000));
  if (minutes === 0) return 'ahora';
  if (minutes < 60) return `en ${minutes} min`;
  const rest = minutes % 60;
  return `en ${Math.floor(minutes / 60)} h${rest ? ` ${rest} min` : ''}`;
}

/**
 * La próxima cita: programada y sin empezar. Primero las de quien mira: la titular también recibe las
 * de su equipo, pero la que tiene que preparar es la suya. Si no le queda ninguna, la siguiente.
 */
export function pickNextSession<T extends DaySession>(sessions: T[], viewer: Viewer | null, now: Date): T | null {
  const ahead = sessions.filter((s) => s.status === 'SCHEDULED' && at(s.startsAt) >= now.getTime())
    .sort((a, b) => at(a.startsAt) - at(b.startsAt));
  return ahead.find((s) => isOwnSession(s, viewer)) ?? ahead[0] ?? null;
}

/** Sesiones que cuentan: las canceladas y a las que no vino nadie se dicen aparte. */
export function countsAsSession(session: { status: string }): boolean {
  return session.status === 'SCHEDULED' || session.status === 'COMPLETED';
}

/** «1 hecha, 4 por delante, 1 cancelada». */
export function daySummary(sessions: DaySession[], now: Date): string {
  const count = (match: (s: DaySession) => boolean) => sessions.filter(match).length;
  const scheduled = (match: (s: DaySession) => boolean) => count((s) => s.status === 'SCHEDULED' && match(s));
  const parts: [number, string, string][] = [
    [count((s) => s.status === 'COMPLETED'), 'hecha', 'hechas'],
    [scheduled((s) => at(s.startsAt) <= now.getTime() && at(s.endsAt) > now.getTime()), 'en curso', 'en curso'],
    [scheduled((s) => at(s.startsAt) > now.getTime()), 'por delante', 'por delante'],
    [scheduled((s) => at(s.endsAt) <= now.getTime()), 'sin cerrar', 'sin cerrar'],
    [count((s) => s.status === 'CANCELLED'), 'cancelada', 'canceladas'],
    [count((s) => s.status === 'NO_SHOW'), 'no vino', 'no vinieron'],
  ];
  return parts.filter(([n]) => n > 0).map(([n, one, many]) => plural(n, one, many)).join(', ');
}

/* ---------- «Te están esperando» ---------- */

export type WaitingKind = 'message' | 'review' | 'request' | 'follow';
export type WaitingRow = { id: string; kind: WaitingKind; patientId: string; name: string; text: string; action: string; href: string };

const TITLE_PREFIX = /^(?:Revisar tarea de|Mensaje de|Revisar seguimiento de)\s+/;
const KIND: Record<string, WaitingKind> = { MESSAGE: 'message', TASK_REVIEW: 'review', FOLLOW_UP: 'follow' };
const ORDER: WaitingKind[] = ['message', 'review', 'request', 'follow'];
const REQUESTS_PAGE = '/agenda/solicitudes';

/** Id del paciente de un aviso: `/patients/<id>…` o `/messages?patientId=<id>`. */
function attentionPatientId(href: string): string {
  const match = /^\/patients\/([^/?#]+)/.exec(href) ?? /[?&]patientId=([^&#]+)/.exec(href);
  return match ? queryId(match[1]) : '';
}

function requestText(request: StaffAppointmentRequestContract): string {
  if (request.type === 'CANCEL') return 'Pide cancelar su cita';
  const what = request.type === 'RESCHEDULE' ? 'Pide cambiar su cita' : 'Pide cita';
  if (!request.startsAt) return what;
  const day = new Intl.DateTimeFormat('es-ES', { weekday: 'short', day: 'numeric' }).format(new Date(request.startsAt)).replace(',', '');
  return `${what}: ${day}, ${formatTime(request.startsAt)}`;
}

/** Una fila por paciente y motivo; las solicitudes dirigidas a otra persona del equipo dicen para quién son («Para Marta»); varios mensajes o tareas de la misma persona van juntos. */
export function waitingRows(attention: AttentionItem[], requests: StaffAppointmentRequestContract[], userId: string | null | undefined): WaitingRow[] {
  const groups = new Map<string, { kind: WaitingKind; patientId: string; name: string; href: string; count: number }>();
  for (const item of attention) {
    const kind = KIND[item.type] ?? 'follow';
    const patientId = attentionPatientId(item.href);
    const key = patientId ? `${kind}-${patientId}` : item.id;
    const seen = groups.get(key);
    if (seen) { seen.count += 1; continue; }
    const href = kind === 'review' && patientId ? patientTasksToReviewHref(patientId)
      : kind === 'follow' && patientId ? `/agenda?patientId=${encodeURIComponent(patientId)}`
        : appHref(item.href);
    groups.set(key, { kind, patientId, name: item.title.replace(TITLE_PREFIX, ''), href, count: 1 });
  }
  const copy = (kind: WaitingKind, count: number): [string, string] =>
    kind === 'message' ? [count === 1 ? 'Mensaje sin leer' : `${count} mensajes sin leer`, 'Responder']
      : kind === 'review' ? [count === 1 ? 'Tarea entregada' : `${count} tareas entregadas`, 'Revisar']
        : ['Sin próxima cita', 'Dar cita'];
  const rows: WaitingRow[] = [...groups].map(([id, group]) => {
    const [text, action] = copy(group.kind, group.count);
    return { id, kind: group.kind, patientId: group.patientId, name: group.name, text, action, href: group.href };
  });
  for (const request of requests) {
    if (request.status !== 'PENDING') continue;
    const forOther = request.therapist.id === userId ? '' : ` · Para ${request.therapist.firstName}`;
    rows.push({ id: `request-${request.id}`, kind: 'request', patientId: request.patient.id, name: fullName(request.patient), text: `${requestText(request)}${forOther}`, action: 'Contestar', href: REQUESTS_PAGE });
  }
  return rows.sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind));
}

/** La API manda como mucho 5 avisos de cada clase y 8 en total: al tocar un tope puede haber más. */
export const SUMMARY_LIMIT = 5;
const ATTENTION_LIMIT = 8;

export function mayHaveMore(attention: AttentionItem[], summary: { pendingReviews: number; unreadMessages: number; followUps: number }): boolean {
  return attention.length >= ATTENTION_LIMIT || [summary.pendingReviews, summary.unreadMessages, summary.followUps].some((n) => n >= SUMMARY_LIMIT);
}

export function peopleCount(rows: WaitingRow[]): number {
  return new Set(rows.map((row) => row.patientId || row.id)).size;
}

/** «6 personas», «al menos 6 personas». */
export function peopleLabel(people: number, more: boolean): string {
  return `${more ? 'al menos ' : ''}${plural(people, 'persona', 'personas')}`;
}

/* ---------- «Tu semana» ---------- */

export type WeekSession = { id: string; startsAt: string; endsAt: string; status: string; therapistId?: string | null };
export type WeekDay = { key: string; short: string; label: string; today: boolean; done: number; ahead: number; unclosed: number; total: number };
export type WeekView = { days: WeekDay[]; total: number; done: number; ahead: number; unclosed: number };

/** De lunes a las 00:00 al lunes siguiente, en la hora del navegador (como la agenda). */
export function weekRange(now: Date): { from: Date; to: Date } {
  const from = new Date(now.getFullYear(), now.getMonth(), now.getDate() - ((now.getDay() + 6) % 7));
  return { from, to: new Date(from.getFullYear(), from.getMonth(), from.getDate() + 7) };
}

const SHORT = ['Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb', 'Dom'];

/** Sábado y domingo solo salen si tienen sesiones o si es hoy. */
export function weekView(sessions: WeekSession[], now: Date): WeekView {
  const { from } = weekRange(now);
  const days = SHORT.map((short, i): WeekDay => {
    const date = new Date(from.getFullYear(), from.getMonth(), from.getDate() + i);
    const own = sessions.filter((s) => countsAsSession(s) && new Date(s.startsAt).toDateString() === date.toDateString());
    const done = own.filter((s) => s.status === 'COMPLETED').length;
    const unclosed = own.filter((s) => s.status === 'SCHEDULED' && at(s.endsAt) <= now.getTime()).length;
    const today = date.toDateString() === now.toDateString();
    const weekday = new Intl.DateTimeFormat('es-ES', { weekday: 'long' }).format(date);
    return { key: short, short, label: `${weekday} ${date.getDate()}${today ? ', hoy' : ''}`, today, done, unclosed, ahead: own.length - done - unclosed, total: own.length };
  }).filter((day, i) => i < 5 || day.total > 0 || day.today);
  const sum = (key: 'total' | 'done' | 'ahead' | 'unclosed') => days.reduce((n, day) => n + day[key], 0);
  return { days, total: sum('total'), done: sum('done'), ahead: sum('ahead'), unclosed: sum('unclosed') };
}

/** «7 hechas, 17 por hacer, 2 sin cerrar». */
export function weekCounts({ done, ahead, unclosed }: Pick<WeekView, 'done' | 'ahead' | 'unclosed'>): string {
  const parts = [done > 0 && plural(done, 'hecha', 'hechas'), ahead > 0 && `${ahead} por hacer`, unclosed > 0 && `${unclosed} sin cerrar`];
  return parts.filter(Boolean).join(', ');
}

export function sessionsLabel(n: number): string {
  return plural(n, 'sesión', 'sesiones');
}
