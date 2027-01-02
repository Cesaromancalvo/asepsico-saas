/**
 * E1 · Horas de las citas de HOY del espacio de prueba: cuatro, repartidas entre mañana y tarde, en
 * hora de Madrid (zona de serie de los espacios) y sea cual sea la zona del servidor.
 *
 * - El día es el del servidor, el mismo con el que «Mi jornada» decide qué es hoy. Vale cualquier día,
 *   también sábado y domingo.
 * - Si al registrarse ya ha pasado la última, esa pasa a la siguiente media hora (como tarde, a las
 *   21:00) para que quede una por delante. Más tarde se quedan las horas de siempre: las citas
 *   conservan la hora al mover las fechas (sample-data-redate.ts) y de noche no tendrían sentido.
 * - Lógica pura: no lee ni escribe la BD.
 */
import { DEFAULT_TIME_ZONE, localToUtc } from '../scheduling/time-zone.util';

const HALF_HOUR_MS = 30 * 60_000;
export const SAMPLE_TODAY_HOURS = [10, 12, 16, 18] as const;
const LATEST_HOUR = 21;

export function sampleTodaySlots(now: Date): Date[] {
  const at = (hour: number) => {
    const slot = localToUtc(now.getFullYear(), now.getMonth() + 1, now.getDate(), hour * 60, DEFAULT_TIME_ZONE);
    if (!slot) throw new Error('Hora de ejemplo no válida');
    return slot;
  };
  const slots = SAMPLE_TODAY_HOURS.map(at);
  const last = slots.length - 1;
  if (slots[last] <= now) {
    const next = new Date((Math.floor(now.getTime() / HALF_HOUR_MS) + 1) * HALF_HOUR_MS);
    if (next <= at(LATEST_HOUR)) slots[last] = next;
  }
  return slots;
}
