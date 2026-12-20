/**
 * Informe de activación del E1: lógica pura (sin BD). Ver PlatformActivationService.
 *
 * Revisión Argos 20/12, respuesta mínima: por espacio, alias correlativo + fechas con granularidad de
 * día (Europe/Madrid) + recuentos + fase. Sin workspaceId, email, nombre del espacio ni de personas.
 * Cada fila se construye campo a campo con la lista cerrada de ACTIVATION_ROW_KEYS: cualquier campo
 * nuevo pasa por Argos.
 */

export const ACTIVATION_WINDOW_DAYS = 30;
export const ACTIVATION_DEADLINE_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;
const MADRID_DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Madrid', year: 'numeric', month: '2-digit', day: '2-digit' });

export type ActivationPhase = 'REGISTERED' | 'VERIFIED' | 'EXPLORING' | 'ACTIVATED' | 'ACTIVATED_WEEK2';

export interface ActivationRow {
  alias: string;
  registeredOn: string;
  phase: ActivationPhase;
  windowClosed: boolean;
  mfaEnabled: boolean | null;
  activeDays: number | null;
  returnedWeek2: boolean | null;
  portalOpened: boolean | null;
  taskReviewed: boolean | null;
  agendaActions: number | null;
  messagesSent: number | null;
  startedFromScratch: boolean | null;
}

export interface ActivationReport {
  generatedOn: string;
  windowDays: number;
  activationDays: number;
  rows: ActivationRow[];
}

/** Lista blanca de claves de cada fila (los tests comprueban que la respuesta no trae ninguna otra). */
export const ACTIVATION_ROW_KEYS = [
  'alias', 'registeredOn', 'phase', 'windowClosed', 'mfaEnabled', 'activeDays', 'returnedWeek2',
  'portalOpened', 'taskReviewed', 'agendaActions', 'messagesSent', 'startedFromScratch',
] as const satisfies readonly (keyof ActivationRow)[];

export function madridDay(date: Date): string {
  return MADRID_DAY.format(date);
}

/** Días naturales (Madrid) entre dos fechas YYYY-MM-DD. */
function dayIndex(fromDay: string, toDay: string): number {
  return Math.round((Date.parse(`${toDay}T00:00:00Z`) - Date.parse(`${fromDay}T00:00:00Z`)) / DAY_MS);
}

/** Alias correlativo por orden de carga de los datos de ejemplo («E1-01»). No se deriva de nombre ni email. */
export function activationAlias(position: number): string {
  return `E1-${String(position).padStart(2, '0')}`;
}

/** Lo que el servicio reúne de un espacio, ya acotado a su titular y a la ventana de 30 días. */
export interface ActivationInput {
  position: number;
  loadedAt: Date;
  clearedAt: Date | null;
  mfaEnabled: boolean;
  /** RefreshToken.createdAt del titular (solo para contar días distintos). */
  accessTimes: Date[];
  /** Primera vez en la ventana (o null) y recuentos de la auditoría del titular. */
  firstPortalOpenedAt: Date | null;
  firstTaskReviewedAt: Date | null;
  agendaActions: number;
  messagesSent: number;
}

export function buildActivationRow(input: ActivationInput, now: Date): ActivationRow {
  const registeredOn = madridDay(input.loadedAt);
  const deadline = input.loadedAt.getTime() + ACTIVATION_DEADLINE_DAYS * DAY_MS;
  const windowClosed = now.getTime() > input.loadedAt.getTime() + ACTIVATION_WINDOW_DAYS * DAY_MS;

  const days = new Set(input.accessTimes.map(madridDay));
  const indexes = [...days].map((d) => dayIndex(registeredOn, d));
  const daysFirstWeek = indexes.filter((i) => i >= 0 && i < ACTIVATION_DEADLINE_DAYS).length;
  const returnedWeek2 = indexes.some((i) => i >= ACTIVATION_DEADLINE_DAYS && i < 2 * ACTIVATION_DEADLINE_DAYS);
  const portalOpened = input.firstPortalOpenedAt !== null;
  const taskReviewed = input.firstTaskReviewedAt !== null;
  const activated =
    daysFirstWeek >= 2 &&
    portalOpened && input.firstPortalOpenedAt!.getTime() <= deadline &&
    taskReviewed && input.firstTaskReviewedAt!.getTime() <= deadline;

  let phase: ActivationPhase = 'REGISTERED';
  if (activated) phase = returnedWeek2 ? 'ACTIVATED_WEEK2' : 'ACTIVATED';
  else if (input.mfaEnabled && (days.size >= 2 || portalOpened || taskReviewed || input.agendaActions > 0)) phase = 'EXPLORING';
  else if (input.mfaEnabled) phase = 'VERIFIED';

  const row: ActivationRow = {
    alias: activationAlias(input.position),
    registeredOn,
    phase,
    windowClosed,
    // Pasada la ventana de 30 días, solo la fase final (Argos, condición 5).
    mfaEnabled: windowClosed ? null : input.mfaEnabled,
    activeDays: windowClosed ? null : days.size,
    returnedWeek2: windowClosed ? null : returnedWeek2,
    portalOpened: windowClosed ? null : portalOpened,
    taskReviewed: windowClosed ? null : taskReviewed,
    agendaActions: windowClosed ? null : input.agendaActions,
    messagesSent: windowClosed ? null : input.messagesSent,
    startedFromScratch: windowClosed ? null : input.clearedAt !== null,
  };
  return row;
}

export function buildActivationReport(inputs: ActivationInput[], now: Date): ActivationReport {
  return {
    generatedOn: madridDay(now),
    windowDays: ACTIVATION_WINDOW_DAYS,
    activationDays: ACTIVATION_DEADLINE_DAYS,
    rows: inputs.map((input) => buildActivationRow(input, now)),
  };
}
