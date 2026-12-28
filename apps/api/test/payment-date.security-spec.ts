import * as contract from '../../../packages/contracts/src/payment-date';
import { dayIn, PAYMENT_DATE_IN_FUTURE, PAYMENT_DATE_INVALID, PAYMENT_DATE_MAX_YEARS_BACK, PAYMENT_DATE_TOO_OLD, resolvePaidAt } from '../src/billing/payment-date.util';

/** Fecha del pago: día del calendario del espacio, sin fechas futuras ni de hace más de un año. */
const MADRID = 'Europe/Madrid';
const code = (fn: () => unknown) => {
  try { fn(); } catch (error: any) { return `${error.getStatus()} ${error.getResponse().code}`; }
  return 'aceptada';
};
const at = (day: string, now: string, tz = MADRID) => resolvePaidAt(day, new Date(now), tz);

describe('Fecha del pago', () => {
  it('hoy → ahora; otro día → las 12:00 locales, en invierno y en verano', () => {
    expect(at('2026-12-28', '2026-12-28T09:30:00Z').toISOString()).toBe('2026-12-28T09:30:00.000Z');
    expect(at('2026-12-27', '2026-12-28T09:30:00Z').toISOString()).toBe('2026-12-27T11:00:00.000Z');
    expect(at('2026-07-01', '2026-12-28T09:30:00Z').toISOString()).toBe('2026-07-01T10:00:00.000Z');
  });

  it('un día pasado se lee igual en Madrid, Canarias y UTC', () => {
    const paidAt = at('2026-12-27', '2026-12-28T09:30:00Z');
    for (const tz of [MADRID, 'Atlantic/Canary', 'UTC']) expect(dayIn(paidAt, tz)).toBe('2026-12-27');
  });

  it('cerca de medianoche manda el día del espacio, no el de UTC', () => {
    const now = '2026-12-27T23:30:00Z'; // en Madrid ya es 28; en Canarias, todavía 27
    expect(at('2026-12-28', now).toISOString()).toBe('2026-12-27T23:30:00.000Z');
    expect(code(() => at('2026-12-28', now, 'Atlantic/Canary'))).toBe(`400 ${PAYMENT_DATE_IN_FUTURE}`);
  });

  it('nada de fechas futuras', () => {
    expect(code(() => at('2026-12-29', '2026-12-28T09:30:00Z'))).toBe(`400 ${PAYMENT_DATE_IN_FUTURE}`);
    expect(code(() => at('2062-12-20', '2026-12-28T09:30:00Z'))).toBe(`400 ${PAYMENT_DATE_IN_FUTURE}`);
  });

  it('hasta un año atrás, incluido; también desde un 29 de febrero', () => {
    expect(code(() => at('2025-12-28', '2026-12-28T09:30:00Z'))).toBe('aceptada');
    expect(code(() => at('2025-12-27', '2026-12-28T09:30:00Z'))).toBe(`400 ${PAYMENT_DATE_TOO_OLD}`);
    expect(code(() => at('2027-02-28', '2028-02-29T09:30:00Z'))).toBe('aceptada');
    expect(code(() => at('2027-02-27', '2028-02-29T09:30:00Z'))).toBe(`400 ${PAYMENT_DATE_TOO_OLD}`);
  });

  it.each(['2026-02-30', '2026-13-01', '2026-00-10', '2025-02-29', '0000-00-00', 'ayer', ''])('un día que no existe no vale (%s)', (day) => {
    expect(code(() => at(day, '2026-12-28T09:30:00Z'))).toBe(`400 ${PAYMENT_DATE_INVALID}`);
  });

  it('el día del cambio de hora vale; con una zona desconocida se usa la de Madrid', () => {
    expect(at('2026-03-29', '2026-12-28T09:30:00Z').toISOString()).toBe('2026-03-29T10:00:00.000Z');
    expect(at('2026-10-25', '2026-12-28T09:30:00Z').toISOString()).toBe('2026-10-25T11:00:00.000Z');
    expect(at('2026-12-27', '2026-12-28T09:30:00Z', 'No/Existe').toISOString()).toBe('2026-12-27T11:00:00.000Z');
  });

  it('el límite y los códigos coinciden con los del contrato', () => {
    const codes: contract.PaymentDateErrorCode[] = [PAYMENT_DATE_INVALID, PAYMENT_DATE_IN_FUTURE, PAYMENT_DATE_TOO_OLD];
    expect(codes).toHaveLength(3);
    expect(PAYMENT_DATE_MAX_YEARS_BACK).toBe(contract.PAYMENT_DATE_MAX_YEARS_BACK);
  });
});
