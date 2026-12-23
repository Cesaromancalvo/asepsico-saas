/*
 * Cálculos de los selectores de fecha y hora. Trabajan con los mismos textos que los campos nativos
 * («AAAA-MM-DD» y «HH:MM»), nunca con instantes: la conversión a la hora de la consulta sigue en cada
 * formulario. Por dentro se usa UTC solo para sumar días, así que los cambios de hora no influyen.
 */

export const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86_400_000;
const pad = (value: number) => String(value).padStart(2, '0');
const toUtc = (key: string) => Date.parse(`${key}T00:00:00Z`);
const toKey = (utc: number) => new Date(utc).toISOString().slice(0, 10);

/** Hoy en el reloj de este dispositivo. */
export function localToday(now: Date = new Date()): string {
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

const format = (options: Intl.DateTimeFormatOptions) => {
  const formatter = new Intl.DateTimeFormat('es-ES', { ...options, timeZone: 'UTC' });
  return (key: string) => formatter.format(toUtc(key));
};
/** «jueves, 24 de diciembre de 2026» */
export const longDateLabel = format({ weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
/** «diciembre de 2026» */
export const monthLabel = format({ month: 'long', year: 'numeric' });

export const addDays = (key: string, days: number) => toKey(toUtc(key) + days * DAY_MS);

/** Mismo día en otro mes; si no existe (31 de enero + 1), el último de ese mes. */
export function addMonths(key: string, months: number): string {
  const [y, m, d] = key.split('-').map(Number);
  const last = new Date(Date.UTC(y, m + months, 0)).getUTCDate();
  return toKey(Date.UTC(y, m - 1 + months, Math.min(d, last)));
}

/** Lunes = 0 … domingo = 6. */
export const weekdayIndex = (key: string) => (new Date(toUtc(key)).getUTCDay() + 6) % 7;

/** Semanas (de lunes a domingo) del mes de esa fecha; null en los huecos de otros meses. */
export function monthWeeks(key: string): (string | null)[][] {
  const first = `${key.slice(0, 7)}-01`;
  const days: (string | null)[] = Array(weekdayIndex(first)).fill(null);
  for (let day = first; day.slice(0, 7) === key.slice(0, 7); day = addDays(day, 1)) days.push(day);
  while (days.length % 7) days.push(null);
  return Array.from({ length: days.length / 7 }, (_, i) => days.slice(i * 7, i * 7 + 7));
}

/** Teclas del calendario: a qué día se mueve el foco, o null si la tecla no es suya. */
export function dayForKey(key: string, day: string, shift = false): string | null {
  switch (key) {
    case 'ArrowLeft': return addDays(day, -1);
    case 'ArrowRight': return addDays(day, 1);
    case 'ArrowUp': return addDays(day, -7);
    case 'ArrowDown': return addDays(day, 7);
    case 'Home': return addDays(day, -weekdayIndex(day));
    case 'End': return addDays(day, 6 - weekdayIndex(day));
    case 'PageUp': return addMonths(day, shift ? -12 : -1);
    case 'PageDown': return addMonths(day, shift ? 12 : 1);
    default: return null;
  }
}

export const TIME_STEP = 15;
export const TIME_OPTIONS = Array.from({ length: (24 * 60) / TIME_STEP }, (_, i) => `${pad(Math.floor((i * TIME_STEP) / 60))}:${pad((i * TIME_STEP) % 60)}`);

/** Hora escrita a mano → «HH:MM», o null. Vale 11:25, 11.25, 11h25, 1125, 925 y 9 (en punto). */
export function parseTime(text: string): string | null {
  const value = text.trim().toLowerCase();
  // «1», «112»: puede ser 11:2x a medio escribir; no se adivina.
  if (/^[0-2](?:\d{2})?$/.test(value)) return null;
  const match = /^(\d{1,2})\s*(?:h|[:.,h\s]\s*(\d{2}))?$/.exec(value) ?? /^(\d{1,2})(\d{2})$/.exec(value);
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2] ?? 0);
  return hours > 23 || minutes > 59 ? null : `${pad(hours)}:${pad(minutes)}`;
}

/** «11», «9h»: la hora vale, pero los minutos los ponemos nosotros. */
export const lacksMinutes = (text: string) => /^\d{1,2}\s*h?$/i.test(text.trim());

/** Posición en la lista de la hora elegida, o de la anterior más cercana. */
export function nearestTimeIndex(value: string): number {
  const time = parseTime(value) ?? '09:00';
  const [h, m] = time.split(':').map(Number);
  return Math.floor((h * 60 + m) / TIME_STEP);
}
