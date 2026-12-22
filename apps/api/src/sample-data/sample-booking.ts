/**
 * E1 · Petición de citas del espacio de prueba: se activa con un horario de EJEMPLO para la titular al
 * cargar los datos de ejemplo. Es la única excepción a «la reserva desde el portal nace apagada».
 *
 * Falla en cerrado: además de lo que ya exige la carga (shouldLoadSampleData), aquí se vuelve a
 * comprobar DEMO_ENVIRONMENT=true exacto, que la invitación usada por ESE espacio lleva la marca
 * withSampleData y que la titular no tiene ya disponibilidad. Si algo falta, no se escribe nada.
 *
 * La activación queda en la auditoría de la carga (SAMPLE_DATA_LOADED, metadata.portalBooking). Al
 * borrar los datos de ejemplo solo se deshace si consta ahí: los espacios anteriores no se tocan.
 */
import type { Prisma } from '@prisma/client';
import { AVAILABILITY_DEFAULTS } from '../scheduling/availability.service';
import { lockTherapistSchedule } from '../scheduling/schedule-lock.util';
import type { WeeklyWindow } from '../scheduling/slot-calculator';

type Tx = Prisma.TransactionClient;

const at = (hour: number) => hour * 60;

/** Lunes a viernes de 10:00 a 14:00; martes y jueves, también de 16:00 a 19:00 (hora del espacio). */
export const SAMPLE_BOOKING_WINDOWS: readonly WeeklyWindow[] = [
  ...[1, 2, 3, 4, 5].map((weekday) => ({ weekday, startMinute: at(10), endMinute: at(14) })),
  ...[2, 4].map((weekday) => ({ weekday, startMinute: at(16), endMinute: at(19) })),
];

export type SampleBookingAudit = { enabled: true; therapistId: string; windows: number } | { enabled: false };

export async function enableSampleBooking(
  tx: Tx,
  params: { workspaceId: string; therapistId: string; registrationInviteId: string },
  env: NodeJS.ProcessEnv = process.env,
): Promise<SampleBookingAudit> {
  if (env.DEMO_ENVIRONMENT !== 'true') return { enabled: false };
  const { workspaceId, therapistId, registrationInviteId } = params;
  const invite = await tx.registrationInvite.findFirst({ where: { id: registrationInviteId, workspaceId, withSampleData: true }, select: { id: true } });
  if (!invite) return { enabled: false };
  const own = { workspaceId, therapistId };
  if ((await tx.therapistAvailability.count({ where: own })) > 0 || (await tx.availabilityWindow.count({ where: own })) > 0) return { enabled: false };

  // El resto de ajustes, con los valores de serie de la base de datos.
  await tx.therapistAvailability.create({ data: { ...own, portalBookingEnabled: true } });
  await tx.availabilityWindow.createMany({ data: SAMPLE_BOOKING_WINDOWS.map((w) => ({ ...own, ...w })) });
  return { enabled: true, therapistId, windows: SAMPLE_BOOKING_WINDOWS.length };
}

const windowKey = (w: WeeklyWindow) => `${w.weekday}:${w.startMinute}-${w.endMinute}`;
const SAMPLE_KEYS = SAMPLE_BOOKING_WINDOWS.map(windowKey).sort().join('|');

/**
 * Al borrar los datos de ejemplo: si las franjas y los ajustes siguen siendo los del ejemplo, se
 * borran las franjas y la opción se apaga; si la titular los ha cambiado, se respetan. Solo en el
 * primer borrado (después, un horario igual al de ejemplo ya es de la titular). Llamar ANTES de
 * marcar sampleDataClearedAt. Devuelve si se ha deshecho.
 */
export async function resetSampleBooking(tx: Tx, workspaceId: string, loadedAction: string): Promise<boolean> {
  const loaded = await tx.auditLog.findFirst({ where: { workspaceId, entityId: workspaceId, action: loadedAction }, select: { metadata: true } });
  const booking = (loaded?.metadata as { portalBooking?: Partial<{ enabled: boolean; therapistId: string }> } | null)?.portalBooking;
  if (booking?.enabled !== true || typeof booking.therapistId !== 'string') return false;
  const own = { workspaceId, therapistId: booking.therapistId };

  // El mismo lock que al guardar la disponibilidad: no se borra un horario que se está cambiando.
  await lockTherapistSchedule(tx, workspaceId, own.therapistId);
  const workspace = await tx.workspace.findUnique({ where: { id: workspaceId }, select: { sampleDataClearedAt: true } });
  if (!workspace || workspace.sampleDataClearedAt) return false;

  const [settings, windows] = await Promise.all([
    tx.therapistAvailability.findFirst({ where: own }),
    tx.availabilityWindow.findMany({ where: own, select: { weekday: true, startMinute: true, endMinute: true } }),
  ]);
  if (!settings) return false;
  // Encender o apagar la opción no cambia el horario: no cuenta como cambio.
  const { portalBookingEnabled: _toggle, ...defaults } = AVAILABILITY_DEFAULTS;
  const sameSettings = (Object.keys(defaults) as (keyof typeof defaults)[]).every((key) => settings[key] === defaults[key]);
  if (!sameSettings || windows.map(windowKey).sort().join('|') !== SAMPLE_KEYS) return false;

  await tx.availabilityWindow.deleteMany({ where: own });
  await tx.therapistAvailability.updateMany({ where: own, data: { portalBookingEnabled: false } });
  return true;
}
