import { ApiError } from './api';
import { HISTORY_FIELDS, historyChanges, type HistoryBase, type HistoryField, type HistoryFields } from './clinical-history';

/** 409: la historia ya no es la que se cargó (la ha guardado otra pestaña, otro dispositivo u otra persona). */
export const isHistoryChanged = (err: unknown) => err instanceof ApiError && err.status === 409 && err.code === 'CLINICAL_HISTORY_CHANGED';

export const HISTORY_FIELD_LABELS: Record<HistoryField, string> = {
  reasonForConsultation: 'Motivo de consulta',
  currentProblem: 'Problema actual y evolución',
  personalHistory: 'Antecedentes personales',
  familyHistory: 'Antecedentes familiares',
  medicalHistory: 'Antecedentes médicos',
  currentMedication: 'Medicación actual',
  primaryDiagnosis: 'Diagnóstico o hipótesis clínica',
  riskFactors: 'Factores de riesgo',
  protectiveFactors: 'Factores protectores',
  clinicalObservations: 'Observaciones clínicas',
};

/** Textos que ese campo puede tener en la API por lo que se ha hecho aquí: el de partida y los enviados sin confirmar. */
export type MaybeSaved = Partial<Record<HistoryField, (string | null)[]>>;

/** Un campo que se ha cambiado aquí y también en la otra versión: decide el profesional. */
export type HistoryConflict = {
  mine: string;
  theirs: string;
  /** Texto nuevo, escrito después de elegir la versión guardada: así no se pierde el que había. */
  edited?: string;
  choice: 'mine' | 'theirs' | 'edited' | null;
};
export type HistoryConflicts = Partial<Record<HistoryField, HistoryConflict>>;

/** La API guarda los textos sin espacios alrededor, y los vacíos como null. */
const same = (a: string | null | undefined, b: string | null | undefined) => (a ?? '').trim() === (b ?? '').trim();

/**
 * Junta lo escrito aquí (`mine`) con la versión actual (`theirs`), partiendo de lo último que se cargó (`base`).
 * Nada de lo escrito se pierde: donde los dos han cambiado el mismo campo, se devuelve un conflicto.
 */
export function mergeHistory(base: HistoryBase, maybe: MaybeSaved, mine: HistoryFields, theirs: HistoryFields) {
  const changed = historyChanges(base, mine);
  const merged = { ...theirs };
  const conflicts: HistoryConflicts = {};
  /** Campos que traen un texto nuevo de la otra versión. */
  const updated: HistoryField[] = [];
  for (const field of HISTORY_FIELDS) {
    const known = [...(field in base ? [base[field]] : []), ...(maybe[field] ?? [])];
    const untouched = known.some((text) => same(text, theirs[field])); // nadie más ha cambiado este campo
    if (!(field in changed)) { if (!untouched) updated.push(field); continue; }
    if (same(mine[field], theirs[field])) continue; // ya está guardado
    merged[field] = mine[field];
    if (!untouched) conflicts[field] = { mine: mine[field] ?? '', theirs: theirs[field] ?? '', choice: null };
  }
  const unsaved = HISTORY_FIELDS.some((field) => !same(merged[field], theirs[field]));
  return { merged, conflicts, updated, unsaved };
}

/** Lo que se ve en la casilla de un campo con dos versiones. */
export const conflictText = (conflict: HistoryConflict) => (conflict.choice ? conflict[conflict.choice] : conflict.mine) ?? '';

/** Escribir en la casilla cambia «lo que tú has escrito»; si ya se había elegido la guardada, es un texto nuevo. */
export function editConflict(conflict: HistoryConflict, value: string): HistoryConflict {
  return conflict.choice === 'theirs' || conflict.choice === 'edited' ? { ...conflict, edited: value, choice: 'edited' } : { ...conflict, mine: value };
}

export const fieldNames = (fields: HistoryField[]) => new Intl.ListFormat('es').format(fields.map((field) => `«${HISTORY_FIELD_LABELS[field]}»`));
