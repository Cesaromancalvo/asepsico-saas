import { afterEach, beforeEach, expect, it, jest } from '@jest/globals';

/* Gestión → «Registrar pago»: volver a registrarlo tras un fallo no lo duplica, y con qué fecha se guarda. Datos ficticios. */

jest.mock('../components/Sidebar', () => ({ __esModule: true, default: () => null }));
let mockConfirm: (reason: string) => Promise<string | null>;
jest.mock('../components/ReasonDialog', () => ({ __esModule: true, default: ({ onConfirm }: { onConfirm: typeof mockConfirm }) => { mockConfirm = onConfirm; return null; } }));

import ManagementPage from '../app/management/page';
import { mount } from './mini-render';

type Payment = { id: string; amountCents: number; method: string; paidAt: string; key: string; reversedAt?: string };
const g = globalThis as any;
const saved = { window: g.window, document: g.document, fetch: g.fetch, raf: g.requestAnimationFrame, now: Date.now };
let payments: Record<string, Payment[]>;
let keys: string[];
let fail: 'antes' | 'después' | null;
let offline: boolean;
let expired: boolean;
let assign: jest.Mock;
let days: unknown[];
let clock: number;
let view: ReturnType<typeof mount>;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const invoice = (id: string) => {
  const active = payments[id].filter((payment) => !payment.reversedAt);
  const paidCents = active.reduce((sum, payment) => sum + payment.amountCents, 0);
  return { id, invoiceNumber: id, status: paidCents === 12000 ? 'PAID' : 'ISSUED', totalCents: 12000, paidCents, dueDate: null, concept: null, patient: { firstName: 'Ana', lastName: 'Ficticia' }, payments: active.map(({ key: _key, ...payment }) => payment) };
};

beforeEach(async () => {
  payments = { A: [], B: [] }; keys = []; fail = null; offline = false; expired = false; assign = jest.fn(); days = [];
  clock = 1_800_000_000_000; // 15/01/2027, 9:00 en Madrid
  Date.now = () => (clock += 1000);
  g.window = { location: { pathname: '/management/', search: '', assign }, setTimeout: () => 0 };
  g.requestAnimationFrame = () => 0;
  g.document = { cookie: '', activeElement: null, contains: () => false };
  g.fetch = async (url: string, init: RequestInit = {}) => {
    const path = url.replace(/^.*\/v1/, '');
    if (expired) return json({ message: 'Unauthorized' }, 401);
    if (path === '/billing/payments') {
      const body = JSON.parse(String(init.body)); keys.push(body.idempotencyKey); days.push(body.paidAt);
      if (fail === 'antes') throw new TypeError('Failed to fetch');
      // Como BillingService.recordPayment.
      if (invoice(body.invoiceId).status === 'PAID') return json({ message: 'La factura no admite pagos' }, 400);
      const existing = Object.values(payments).flat().find((payment) => payment.key === body.idempotencyKey);
      if (existing && (existing.method !== body.method || existing.paidAt.slice(0, 10) !== body.paidAt)) return json({ message: 'La clave de idempotencia ya se utilizó para otra operación' }, 400);
      const payment = existing ?? { id: `p${keys.length}`, amountCents: body.amountCents, method: body.method, paidAt: `${body.paidAt}T11:00:00.000Z`, key: body.idempotencyKey };
      if (!existing) payments[body.invoiceId].push(payment);
      if (fail === 'después') throw new TypeError('Failed to fetch');
      return json(payment);
    }
    if (path.endsWith('/reverse')) { Object.values(payments).flat().find((payment) => path.includes(`/${payment.id}/`))!.reversedAt = 'x'; return json({}); }
    if (/^\/billing\/invoices\/\w$/.test(path)) return json({ ...invoice(path.slice(-1)), lines: [] });
    if (offline) throw new TypeError('Failed to fetch');
    if (path === '/billing/invoices') return json([invoice('A'), invoice('B')]);
    if (path === '/billing/summary') return json({ invoicedCents: 0, collectedCents: 0, outstandingCents: 0, overdueCount: 0 });
    return json({ data: [] });
  };
  view = mount(<ManagementPage />, (type) => {
    const node = {
      open: false,
      showModal() { node.open = true; },
      close() { node.open = false; view.find('dialog', (p) => /payment-dialog/.test(p.className)).props.onClose(); },
    };
    return type === 'dialog' ? node : {};
  });
  await view.settle();
});
afterEach(() => { Date.now = saved.now; Object.assign(g, { window: saved.window, document: saved.document, fetch: saved.fetch, requestAnimationFrame: saved.raf }); });

const dialogText = () => { const read = (node: any): string => (typeof node === 'string' ? node : node.children.map(read).join('')); return read(view.find('dialog', (p) => /payment-dialog/.test(p.className))); };
const dateField = () => view.find('input', (p) => p.type === 'date' && p.max !== undefined);

/** Abre «Registrar pago» en ese cobro (cierra antes el diálogo si sigue abierto por un fallo). */
async function open(id: 'A' | 'B') {
  if (dialogText()) { view.find('button', (_p, text) => text === 'Cancelar').props.onClick(); await view.settle(); }
  const rows = view.find('div', (p) => p.className === 'billing-list').children as any[];
  const find = (node: any): any => (typeof node === 'string' ? null : node.type === 'button' && node.children.join('') === 'Registrar pago' ? node : node.children.map(find).find(Boolean));
  find(rows[id === 'A' ? 0 : 1]).props.onClick();
  await view.settle();
}
async function send() {
  const isPayment = (node: any): any => (typeof node === 'string' ? null : node.type === 'form' ? node : node.children.map(isPayment).find(Boolean));
  void isPayment(view.find('dialog', (p) => /payment-dialog/.test(p.className))).props.onSubmit({ preventDefault: () => undefined });
  await view.settle(); await view.settle();
}
async function pay(id: 'A' | 'B', amount: string, method = 'CARD', day?: string) {
  await open(id);
  view.change('input', (p) => p.autoComplete === 'off', amount);
  const select = view.find('select', (p) => ['CARD', 'CASH'].includes(p.value));
  select.props.onChange({ target: { value: method } });
  if (day !== undefined) dateField().props.onChange({ target: { value: day } });
  await view.settle();
  await send();
}

it('si falla, el mismo pago vuelve a salir con la misma clave; otro cobro u otro importe, con otra', async () => {
  fail = 'antes';
  await pay('A', '60');
  expect(view.text()).toContain('No hemos podido confirmar que el pago se haya registrado');
  await pay('A', '60');
  await pay('A', '50');
  await pay('B', '60');
  await pay('A', '60'); // vuelve al de antes
  const [first, again, amount, other, back] = keys;
  expect([again, back]).toEqual([first, first]);
  expect(new Set([first, amount, other]).size).toBe(3);
});

it('se guardó pero no llegó la respuesta, ni la lista: repetirlo no lo duplica', async () => {
  fail = 'después'; offline = true;
  await pay('A', '60');
  fail = null; offline = false;
  await pay('A', '60');
  expect(payments.A).toHaveLength(1);
  expect(view.text()).toContain('Pago registrado.');
});

it('se guardó sin respuesta y la lista ya lo trae: se dice que está registrado', async () => {
  fail = 'después';
  await pay('A', '60', 'CASH');
  expect(view.text()).toContain('ya estaba registrado (Efectivo)');
  expect(view.text()).not.toContain('No hemos podido confirmar');
});

it('otro pago del mismo importe, después de uno guardado, es un pago nuevo', async () => {
  await pay('A', '60');
  await pay('A', '60');
  expect(new Set(keys).size).toBe(2);
  expect(payments.A).toHaveLength(2);
});

it.each([['el cobro queda pagado del todo', '120', 'CARD'], ['se repite con otro método', '60', 'CASH']])('el reintento lo rechaza la API porque ya estaba guardado (%s): se dice, sin error técnico', async (_name, amount, method) => {
  fail = 'después'; offline = true;
  await pay('A', amount);
  fail = null; offline = false;
  await pay('A', amount, method);
  expect(payments.A).toHaveLength(1);
  expect(view.text()).toContain('ya estaba registrado (Tarjeta)');
  expect(view.text()).not.toMatch(/idempotencia|no admite pagos/);
});

it('un importe que no es un número no se envía', async () => {
  await pay('A', 'abc');
  expect(view.text()).toContain('Revisa el importe del pago.');
  expect(keys).toEqual([]);
});

it('si la API devuelve un pago ya revertido no se da por registrado; al repetirlo, se registra', async () => {
  fail = 'después'; offline = true;
  await pay('A', '60');
  payments.A[0].reversedAt = '2027-01-05'; // revertido desde otro dispositivo
  fail = null; offline = false;
  await pay('A', '60');
  expect(view.text()).toContain('No se ha registrado el pago: el anterior se guardó y después se revirtió.');
  expect(view.text()).not.toContain('Pago registrado.');
  await pay('A', '60');
  expect(view.text()).toContain('Pago registrado.');
  expect(payments.A.filter((payment) => !payment.reversedAt)).toHaveLength(1);
});

it('si devuelve uno que ya estaba en la lista antes del primer intento, tampoco', async () => {
  await pay('A', '60');
  const real = g.fetch;
  g.fetch = async (url: string, init: RequestInit = {}) => (url.endsWith('/billing/payments') ? json(payments.A[0]) : real(url, init));
  await pay('A', '60');
  expect(view.text()).toContain('No se ha registrado un pago nuevo: ese ya estaba en la lista.');
  g.fetch = real;
  await pay('A', '60');
  expect(view.text()).toContain('Pago registrado.');
  expect(payments.A).toHaveLength(2);
});

it('si el pago sin confirmar ya se veía en la lista al repetirlo, se dice, y el siguiente es nuevo', async () => {
  fail = 'después'; offline = true;
  await pay('A', '60');
  fail = null; offline = false;
  await pay('B', '10'); // actualiza la lista
  await pay('A', '60');
  expect(view.text()).toContain('ya estaba registrado (Tarjeta). Si este es otro pago, vuelve a registrarlo.');
  await pay('A', '60');
  expect(payments.A).toHaveLength(2);
});

it('al revertir un pago se olvidan las claves de ese cobro', async () => {
  await pay('A', '60');
  fail = 'antes';
  await pay('A', '50');
  view.find('button', (_p, text) => text === 'Ver detalle').props.onClick();
  await view.settle();
  view.find('button', (_p, text) => text === 'Revertir pago').props.onClick();
  await view.settle();
  await mockConfirm('Motivo ficticio');
  await view.settle();
  expect(payments.A[0].reversedAt).toBeTruthy();
  await pay('A', '50');
  expect(new Set(keys).size).toBe(3);
});

it('sin tocar la fecha se guarda con la de hoy en la consulta, no en el navegador', async () => {
  clock = Date.parse('2027-01-15T23:30:00Z'); // en Madrid ya es 16
  await pay('A', '60');
  expect(days).toEqual(['2027-01-16']);
  expect(view.text()).toContain('Pago registrado.');
  expect(view.text()).not.toContain('Fecha:');
});

it('la última fecha usada se conserva en el siguiente pago, se lee junto al botón y se puede volver a hoy', async () => {
  await pay('A', '60', 'CARD', '2027-01-10');
  expect(view.text()).toContain('Pago registrado. Fecha: 10 de enero de 2027.');
  await open('B');
  expect(dateField().props.value).toBe('2027-01-10');
  expect(dialogText()).toContain('Se guardará con fecha 10 de enero de 2027.');
  view.find('button', (_p, text) => text === 'Poner hoy').props.onClick();
  await view.settle();
  expect(dialogText()).toContain('Se guardará con fecha de hoy.');
  await send();
  expect(days).toEqual(['2027-01-10', '2027-01-15']);
});

it('una fecha elegida y no guardada no se arrastra', async () => {
  await open('A');
  dateField().props.onChange({ target: { value: '2027-01-10' } });
  await view.settle();
  await open('B');
  expect(dateField().props.value).toBe('2027-01-15');
});

it('al cambiar de día la fecha vuelve a hoy', async () => {
  await pay('A', '60', 'CARD', '2027-01-10');
  clock += 24 * 3600_000;
  await open('B');
  expect(dateField().props.value).toBe('2027-01-16');
});

it('si el día cambia con el diálogo abierto, no se guarda sin volver a mirar la fecha', async () => {
  await open('A');
  clock += 24 * 3600_000;
  await send();
  expect(keys).toEqual([]);
  expect(dialogText()).toContain('Ha cambiado el día');
  await send();
  expect(days).toEqual(['2027-01-16']);
});

it('otra fecha es otro intento; volver a la de antes recupera su clave', async () => {
  fail = 'antes';
  await pay('A', '60', 'CARD', '2027-01-10');
  await pay('A', '60', 'CARD', '2027-01-11');
  await pay('A', '60', 'CARD', '2027-01-10');
  expect(keys[1]).not.toBe(keys[0]);
  expect(keys[2]).toBe(keys[0]);
});

it('Argos: el primer intento se guarda sin respuesta y se cambia la fecha: queda un solo pago', async () => {
  fail = 'después'; offline = true;
  await pay('A', '60', 'CARD', '2027-01-10');
  // Sin poder comprobarlo, ni el importe ni la fecha se pueden cambiar, tampoco al cerrar y volver a abrir.
  await open('A');
  expect(dateField().props).toMatchObject({ value: '2027-01-10', readOnly: true });
  expect(view.find('input', (p) => p.autoComplete === 'off').props).toMatchObject({ value: '60', readOnly: true });
  fail = null; offline = false;
  view.find('button', (_p, text) => text === 'Comprobar pagos').props.onClick();
  await view.settle();
  expect(dialogText()).toContain('10 de enero de 2027 · Tarjeta60,00');
  expect(dateField().props.readOnly).toBe(false);
  // Aunque cambie la fecha y lo envíe sin fijarse, no se registra otro.
  dateField().props.onChange({ target: { value: '2027-01-11' } });
  await view.settle();
  await send();
  expect(dialogText()).toContain('El pago anterior sí se guardó');
  expect(payments.A).toHaveLength(1);
  expect(keys).toHaveLength(1);
  // Si de verdad es otro pago, el siguiente envío sí lo registra.
  await send();
  expect(payments.A).toHaveLength(2);
});

it('sin conexión para comprobarlo, un pago con otra fecha no se envía', async () => {
  fail = 'después'; offline = true;
  await pay('A', '60', 'CARD', '2027-01-10');
  view.find('button', (_p, text) => text === 'Comprobar pagos').props.onClick();
  await view.settle();
  expect(dialogText()).toContain('No se han podido cargar los pagos');
  dateField().props.onChange({ target: { value: '2027-01-11' } });
  await view.settle();
  await send();
  expect(keys).toHaveLength(1);
  expect(dialogText()).toContain('No se ha enviado nada');
});

it('el pago llega al servidor después de mirar la lista: se vuelve a mirar antes de enviar otro', async () => {
  fail = 'antes';
  await pay('A', '60', 'CARD', '2027-01-10');
  fail = null;
  payments.A.push({ id: 'tarde', amountCents: 6000, method: 'CARD', paidAt: '2027-01-10T11:00:00.000Z', key: keys[0] });
  dateField().props.onChange({ target: { value: '2027-01-11' } });
  await view.settle();
  await send();
  expect(keys).toHaveLength(1);
  expect(payments.A).toHaveLength(1);
});

it.each([['', 'Escribe una fecha válida.'], ['2027-01-16', 'posterior a hoy'], ['2026-01-14', 'más de un año']])('la fecha «%s» no se envía y se explica', async (day, text) => {
  await pay('A', '60', 'CARD', day);
  expect(keys).toEqual([]);
  expect(dialogText()).toContain(text);
});

it('si la API rechaza la fecha, se explica dentro del diálogo y sigue abierto', async () => {
  const real = g.fetch;
  g.fetch = async (url: string, init: RequestInit = {}) => (url.endsWith('/billing/payments') ? json({ code: 'PAYMENT_DATE_IN_FUTURE', message: 'La fecha del pago no puede ser posterior a hoy' }, 400) : real(url, init));
  await pay('A', '60');
  expect(dialogText()).toContain('La fecha del pago no puede ser posterior a hoy');
});

const methodField = () => view.find('select', (p) => ['CARD', 'CASH'].includes(p.value));

it('con un intento sin comprobar, el método tampoco se puede cambiar; al comprobarlo, sí', async () => {
  fail = 'después'; offline = true;
  await pay('A', '60', 'CASH');
  expect(methodField().props).toMatchObject({ value: 'CASH', disabled: true });
  await open('A');
  expect(methodField().props).toMatchObject({ value: 'CASH', disabled: true });
  fail = null; offline = false;
  view.find('button', (_p, text) => text === 'Comprobar pagos').props.onClick();
  await view.settle();
  expect(methodField().props.disabled).toBe(false);
});

it.each([['sin comprobarlo', false], ['después de comprobarlo', true]])('guardado sin respuesta, se repite con otro método (%s), la API lo rechaza y la lista no carga: no dice que no se ha registrado', async (_name, checked) => {
  fail = 'después'; offline = true;
  await pay('A', '60');
  fail = null;
  if (checked) {
    offline = false;
    view.find('button', (_p, text) => text === 'Comprobar pagos').props.onClick();
    await view.settle();
    offline = true;
  }
  methodField().props.onChange({ target: { value: 'CASH' } });
  await view.settle();
  await send();
  expect(keys).toHaveLength(2);
  expect(dialogText()).not.toContain('No se ha registrado');
  expect(dialogText()).toContain('No hemos podido confirmar que el pago se haya registrado');
  expect(dialogText()).toContain('Comprobar pagos');
  expect(methodField().props.disabled).toBe(true);
  // Al volver la conexión se ve el que se guardó, y sigue habiendo uno.
  offline = false;
  view.find('button', (_p, text) => text === 'Comprobar pagos').props.onClick();
  await view.settle();
  expect(dialogText()).toContain('Tarjeta60,00');
  expect(payments.A).toHaveLength(1);
});

it('sesión caducada con el diálogo abierto: no se va a la entrada, conserva el importe y después se paga una vez', async () => {
  expired = true;
  await pay('A', '60');
  expect(assign).not.toHaveBeenCalled();
  expect(dialogText()).toContain('Tu sesión ha caducado');
  expect(view.find('input', (p) => p.autoComplete === 'off').props.value).toBe('60');
  expired = false;
  await send();
  expect(payments.A).toHaveLength(1);
});
