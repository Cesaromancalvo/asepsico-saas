import { ApiError } from './api';

/**
 * Campos editables de la historia clínica y su longitud máxima: los de UpdateClinicalHistoryDto. Es lo
 * ÚNICO que se envía al guardar; la API rechaza con 400 cualquier otro (`id`, `createdAt`…), así que
 * nunca se le devuelve el objeto recibido. test/clinical-history-save.spec.tsx la compara con el DTO.
 */
export const HISTORY_FIELD_LIMITS = {
  reasonForConsultation: 5000,
  currentProblem: 10000,
  personalHistory: 10000,
  familyHistory: 10000,
  medicalHistory: 10000,
  currentMedication: 5000,
  primaryDiagnosis: 5000,
  riskFactors: 10000,
  protectiveFactors: 10000,
  clinicalObservations: 15000,
} as const;

export type HistoryField = keyof typeof HISTORY_FIELD_LIMITS;
export type HistoryFields = Record<HistoryField, string | null>;
export const HISTORY_FIELDS = Object.keys(HISTORY_FIELD_LIMITS) as HistoryField[];

export function historyPayload(history: HistoryFields): HistoryFields {
  return Object.fromEntries(HISTORY_FIELDS.map((field) => [field, history[field] ?? null])) as HistoryFields;
}

/** Campos que han cambiado en pantalla desde que se envió `sent`: la respuesta no debe pisarlos. */
export function editedSince(sent: HistoryFields, current: HistoryFields): Partial<HistoryFields> {
  return Object.fromEntries(HISTORY_FIELDS.filter((field) => (current[field] ?? null) !== sent[field]).map((field) => [field, current[field]]));
}

export function historySaveError(err: unknown): string {
  const kept = 'Lo que has escrito sigue en pantalla.';
  // Sin respuesta, o con un fallo del servidor, pudo guardarse: repetirlo no duplica nada.
  if (!(err instanceof ApiError) || err.status >= 500) return `No hemos podido confirmar que se haya guardado. ${kept} Vuelve a pulsar «Guardar».`;
  // Los errores de validación llegan como lista, en inglés y con nombres técnicos.
  if (Array.isArray(err.body.message) || !err.message) return `No se ha podido guardar la historia clínica. ${kept} Si vuelve a ocurrir, avísanos.`;
  if (err.message.includes('Lo que has escrito sigue en pantalla')) return err.message; // sesión caducada: ya lo dice
  return `${err.message.replace(/\.?$/, '.')} ${kept}`;
}
