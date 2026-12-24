/** Longitud como la cuenta la API (`@MaxLength`): un emoji de dos unidades UTF-16 vale por uno. */
export const textLength = (text: string) => [...text].length;

/** Topes de UpdateSessionNotesDto y de `notes` en CreateSessionDto. test/text-limits.spec.tsx los compara con ellos. */
export const SESSION_NOTES_LIMIT = 10000;
export const SESSION_SUMMARY_LIMIT = 3000;
export const NEW_SESSION_NOTE_LIMIT = 1000;
