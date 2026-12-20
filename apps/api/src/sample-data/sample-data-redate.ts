/**
 * E1 · Citas de ejemplo con fechas desde el día de entrada (arreglo 2, Argos 20/12 punto 5).
 *
 * Si la titular entra días después de registrarse, la agenda de ejemplo estaría en el pasado. Aquí
 * se calcula cuánto desplazar TODAS las citas de los pacientes de ejemplo (isDemo) para que queden
 * en la misma posición relativa a «hoy» que tenían el día al que están referidas
 * (Workspace.sampleDataDatedAt, o sampleDataLoadedAt si nunca se han desplazado).
 *
 * - Solo hacia delante y en días enteros (hora local del servidor, igual que la carga).
 * - Lunes a viernes: si una cita cae en fin de semana, las que estaban antes del día de referencia
 *   (pasadas) van al viernes anterior y las demás al lunes siguiente. Las del mismo día de
 *   referencia («hoy» en la carga) se quedan en hoy, como en la carga.
 * - Lógica pura: no lee ni escribe la BD (eso lo hace SampleDataGuideService).
 */

const DAY_MS = 24 * 60 * 60 * 1000;

export function startOfLocalDay(date: Date): Date {
  const d = new Date(date);
  d.setHours(0, 0, 0, 0);
  return d;
}

/** Días naturales (locales) entre el día de `from` y el día de `to`. Redondeado por los cambios de hora. */
export function localDaysBetween(from: Date, to: Date): number {
  return Math.round((startOfLocalDay(to).getTime() - startOfLocalDay(from).getTime()) / DAY_MS);
}

function addLocalDays(date: Date, days: number): Date {
  const d = new Date(date);
  d.setDate(d.getDate() + days);
  return d;
}

function toWeekday(date: Date, direction: -1 | 1): Date {
  const d = new Date(date);
  while (d.getDay() === 0 || d.getDay() === 6) d.setDate(d.getDate() + direction);
  return d;
}

export interface RedateSession { id: string; startsAt: Date; endsAt: Date }
export interface RedatedSession { id: string; startsAt: Date; endsAt: Date }

/**
 * Nuevas fechas de cada cita. `datedAt` es el día al que están referidas hoy; `now`, el día de
 * entrada. Con 0 días (o negativo) no hay nada que mover.
 */
export function planRedate(sessions: readonly RedateSession[], datedAt: Date, now: Date): { shiftDays: number; sessions: RedatedSession[] } {
  const shiftDays = localDaysBetween(datedAt, now);
  if (shiftDays <= 0) return { shiftDays: 0, sessions: [] };
  const anchorStart = startOfLocalDay(datedAt).getTime();
  const anchorEnd = anchorStart + DAY_MS;
  const planned = sessions.map((s) => {
    const duration = s.endsAt.getTime() - s.startsAt.getTime();
    const shifted = addLocalDays(s.startsAt, shiftDays);
    const original = s.startsAt.getTime();
    const sameDayAsAnchor = original >= anchorStart && original < anchorEnd;
    const startsAt = sameDayAsAnchor ? shifted : toWeekday(shifted, original < anchorStart ? -1 : 1);
    return { id: s.id, startsAt, endsAt: new Date(startsAt.getTime() + duration) };
  });
  return { shiftDays, sessions: planned };
}
