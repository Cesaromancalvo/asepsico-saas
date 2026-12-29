/**
 * Fecha del pago en POST /api/v1/billing/payments (OWNER/ADMIN/ASSISTANT, CSRF).
 *
 * `paidAt` es un DÍA del calendario del espacio, «AAAA-MM-DD», sin hora (el valor de un <input type="date">).
 * Opcional: sin él, el pago queda con la fecha y hora de ahora. «Hoy» es el de la zona horaria del
 * espacio (GET /api/v1/scheduling/time-zone), no el del navegador.
 *
 * Errores 400 con `code`:
 *   PAYMENT_DATE_INVALID   → la fecha no existe (p. ej. 30 de febrero).
 *   PAYMENT_DATE_IN_FUTURE → posterior a hoy.
 *   PAYMENT_DATE_TOO_OLD   → de hace más de PAYMENT_DATE_MAX_YEARS_BACK años.
 * Con otro formato, 400 de validación sin `code`.
 *
 * Repetir una petición con la misma idempotencyKey devuelve el pago ya registrado. Con otra fecha es
 * otra operación (400): la web necesita una clave nueva si cambia la fecha.
 */
export const PAYMENT_DATE_MAX_YEARS_BACK = 1;

export type PaymentDateErrorCode = 'PAYMENT_DATE_INVALID' | 'PAYMENT_DATE_IN_FUTURE' | 'PAYMENT_DATE_TOO_OLD';

export interface RecordPaymentRequest {
  invoiceId: string;
  amountCents: number;
  method: 'CASH' | 'CARD' | 'BANK_TRANSFER' | 'BIZUM' | 'DIRECT_DEBIT' | 'OTHER';
  /** «AAAA-MM-DD». */
  paidAt?: string;
  reference?: string;
  idempotencyKey?: string;
  notes?: string;
}
