import { afterEach, beforeEach, expect, it, jest } from '@jest/globals';

/* Gestión → «Registrar pago»: volver a registrarlo tras un fallo no lo duplica. Datos ficticios. */

jest.mock('../components/Sidebar', () => ({ __esModule: true, default: () => null }));
let mockConfirm: (reason: string) => Promise<string | null>;
jest.mock('../components/ReasonDialog', () => ({ __esModule: true, default: ({ onConfirm }: { onConfirm: typeof mockConfirm }) => { mockConfirm = onConfirm; return null; } }));

import ManagementPage from '../app/management/page';
import { mount } from './mini-render';

type Payment = { id: string; amountCents: number; method: string; paidAt: string; key: string; reversedAt?: string };
const g = globalThis as any;
const saved = { window: g.window, document: g.document, fetch: g.fetch, now: Date.now };
let payments: Record<string, Payment[]>;
let keys: string[];
let fail: 'antes' | 'después' | null;
let offline: boolean;
let answers: string[];
let view: ReturnType<typeof mount>;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const invoice = (id: string) => {
  const active = payments[id].filter((payment) => !payment.reversedAt);
  const paidCents = active.reduce((sum, payment) => sum + payment.amountCents, 0);
  return { id, invoiceNumber: id, status: paidCents === 12000 ? 'PAID' : 'ISSUED', totalCents: 12000, paidCents, dueDate: null, concept: null, patient: { firstName: 'Ana', lastName: 'Ficticia' }, payments: active.map(({ key: _key, ...payment }) => payment) };
};

beforeEach(async () => {
  payments = { A: [], B: [] }; keys = []; fail = null; offline = false; answers = [];
  let clock = 1_800_000_000_000;
  Date.now = () => (clock += 1000);
  g.window = { location: { pathname: '/management/', search: '' }, prompt: () => answers.shift() ?? null };
  g.document = { cookie: '' };
  g.fetch = async (url: string, init: RequestInit = {}) => {
    const path = url.replace(/^.*\/v1/, '');
    if (path === '/billing/payments') {
      const body = JSON.parse(String(init.body)); keys.push(body.idempotencyKey);
      if (fail === 'antes') throw new TypeError('Failed to fetch');
      // Como BillingService.recordPayment.
      if (invoice(body.invoiceId).status === 'PAID') return json({ message: 'La factura no admite pagos' }, 400);
      const existing = Object.values(payments).flat().find((payment) => payment.key === body.idempotencyKey);
      if (existing && existing.method !== body.method) return json({ message: 'La clave de idempotencia ya se utilizó para otra operación' }, 400);
      const payment = existing ?? { id: `p${keys.length}`, amountCents: body.amountCents, method: body.method, paidAt: '2027-01-05', key: body.idempotencyKey };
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
  view = mount(<ManagementPage />);
  await view.settle();
});
afterEach(() => { Date.now = saved.now; Object.assign(g, { window: saved.window, document: saved.document, fetch: saved.fetch }); });

async function pay(id: 'A' | 'B', amount: string, method = 'CARD') {
  answers = [amount, method];
  const rows = view.find('div', (p) => p.className === 'billing-list').children as any[];
  const find = (node: any): any => (typeof node === 'string' ? null : node.type === 'button' && node.children.join('') === 'Registrar pago' ? node : node.children.map(find).find(Boolean));
  find(rows[id === 'A' ? 0 : 1]).props.onClick();
  await view.settle(); await view.settle();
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
