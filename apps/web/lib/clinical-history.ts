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

/** Lo último que se sabe que tiene la API. Un campo ausente es «no se sabe»: se vuelve a enviar. */
export type HistoryBase = Partial<HistoryFields>;

/** Solo los campos editables de lo que devuelve la API. */
export function historyFields(history: Partial<HistoryFields>): HistoryFields {
  return Object.fromEntries(HISTORY_FIELDS.map((field) => [field, history[field] ?? null])) as HistoryFields;
}

/** Lo que hay que enviar: los campos distintos de `base`. Uno vaciado cuenta como cambio (se envía ''). */
export function historyChanges(base: HistoryBase, current: HistoryFields): Partial<HistoryFields> {
  return Object.fromEntries(
    HISTORY_FIELDS.filter((field) => !(field in base) || (base[field] ?? '') !== (current[field] ?? '')).map((field) => [field, current[field] ?? '']),
  );
}

/** Tras un guardado sin confirmar no se sabe qué quedó en la API: esos campos dejan de tener base. */
export function withoutFields(base: HistoryBase, sent: Partial<HistoryFields>): HistoryBase {
  return Object.fromEntries(Object.entries(base).filter(([field]) => !(field in sent)));
}

/** Sin respuesta, o con un fallo del servidor, el guardado pudo llegar a hacerse. */
export const isUnconfirmed = (err: unknown) => !(err instanceof ApiError) || err.status >= 500;

export function historySaveError(err: unknown): string {
  const kept = 'Lo que has escrito sigue en pantalla.';
  if (isUnconfirmed(err)) return `No hemos podido confirmar que se haya guardado. ${kept} Vuelve a pulsar «Guardar».`;
  // Los errores de validación llegan como lista, en inglés y con nombres técnicos.
  if (!(err instanceof ApiError) || Array.isArray(err.body.message) || !err.message) return `No se ha podido guardar la historia clínica. ${kept} Si vuelve a ocurrir, avísanos.`;
  if (err.message.includes('Lo que has escrito sigue en pantalla')) return err.message; // sesión caducada: ya lo dice
  return `${err.message.replace(/\.?$/, '.')} ${kept}`;
}
