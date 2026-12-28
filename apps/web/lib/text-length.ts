/** Longitud como la cuenta la API (`@MaxLength`): un emoji de dos unidades UTF-16 vale por uno. */
export const textLength = (text: string) => [...text].length;

/** Topes de UpdateSessionNotesDto y de `notes` en CreateSessionDto. test/text-limits.spec.tsx los compara con ellos. */
export const SESSION_NOTES_LIMIT = 10000;
export const SESSION_SUMMARY_LIMIT = 3000;
export const NEW_SESSION_NOTE_LIMIT = 1000;

/** Topes de CreateClinicalProcessDto (los mismos al editar) y del motivo de consulta en CreatePatientDto. */
export const PROCESS_LIMITS = { title: 160, consultationReason: 4000, goals: 6000, internalNotes: 6000, frequency: 120 } as const;
export const NEW_PATIENT_REASON_LIMIT = 2000;

/** Topes del resto de formularios, con los nombres de los campos de su DTO. */
export const ASSESSMENT_NOTES_LIMIT = 2000;
export const GOAL_TITLE_LIMIT = 180;
export const TASK_LIMITS = { title: 180, instructions: 5000 } as const;
export const TASK_TEMPLATE_LIMITS = { title: 180, instructions: 5000, category: 80 } as const;
export const RESOURCE_LIMITS = { title: 180, description: 2000 } as const;
export const DOCUMENT_LIMITS = { title: 180, description: 5000, fileName: 255, mimeType: 120, storageKey: 500 } as const;
export const CONSENT_LIMITS = { title: 180, signedBy: 180, notes: 3000 } as const;
export const REPORT_LIMITS = { title: 180, content: 30000 } as const;
export const INVOICE_NOTES_LIMIT = 1000;
/** VoidInvoiceDto y ReversePaymentDto. */
export const REASON_LIMIT = 500;
