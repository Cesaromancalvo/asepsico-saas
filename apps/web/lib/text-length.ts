/** Longitud como la cuenta la API (`@MaxLength`): un emoji de dos unidades UTF-16 vale por uno. */
export const textLength = (text: string) => [...text].length;

/** Topes de UpdateSessionNotesDto y de `notes` en CreateSessionDto. test/text-limits.spec.tsx los compara con ellos. */
export const SESSION_NOTES_LIMIT = 10000;
export const SESSION_SUMMARY_LIMIT = 3000;
export const NEW_SESSION_NOTE_LIMIT = 1000;

/** Topes de CreateClinicalProcessDto (los mismos al editar) y del motivo de consulta en CreatePatientDto. */
export const PROCESS_LIMITS = { title: 160, consultationReason: 4000, goals: 6000, internalNotes: 6000, frequency: 120 } as const;
export const NEW_PATIENT_REASON_LIMIT = 2000;
