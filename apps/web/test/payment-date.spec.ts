import { expect, it } from '@jest/globals';
import { dayIn, formatDay, oldestPaymentDay, paymentDayError, rememberedPaymentDay } from '../lib/payment-date';

it('el día es el de la zona de la consulta', () => {
  expect(dayIn('2026-12-31T23:30:00Z', 'Europe/Madrid')).toBe('2027-01-01');
  expect(dayIn('2026-12-31T23:30:00Z', 'Atlantic/Canary')).toBe('2026-12-31');
});

it('admite desde hoy hace un año hasta hoy, los dos incluidos (con año bisiesto)', () => {
  expect(oldestPaymentDay('2028-02-29')).toBe('2027-02-28');
  expect(paymentDayError('2026-12-28', '2026-12-28')).toBeNull();
  expect(paymentDayError('2025-12-28', '2026-12-28')).toBeNull();
  expect(paymentDayError('2025-12-27', '2026-12-28')).toMatch(/más de un año/);
  expect(paymentDayError('2026-12-29', '2026-12-28')).toMatch(/posterior a hoy/);
  expect(paymentDayError('', '2026-12-28')).toMatch(/válida/);
});

it('la última fecha solo se ofrece el mismo día en que se usó', () => {
  const last = { day: '2026-12-20', chosenOn: '2026-12-28' };
  expect(rememberedPaymentDay(last, '2026-12-28')).toBe('2026-12-20');
  expect(rememberedPaymentDay(last, '2026-12-29')).toBe('2026-12-29');
  expect(rememberedPaymentDay(null, '2026-12-28')).toBe('2026-12-28');
});

it('se lee sin correrse de día', () => expect(formatDay('2026-12-23')).toBe('23 de diciembre de 2026'));
