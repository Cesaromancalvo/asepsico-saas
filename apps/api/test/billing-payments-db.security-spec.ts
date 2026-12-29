import { PrismaClient } from '@prisma/client';
import { BillingService } from '../src/billing/billing.service';
import { dayIn } from '../src/billing/payment-date.util';

/**
 * Pagos simultáneos y repetidos sobre un cobro, con PostgreSQL REAL: el total no se supera, el saldo
 * guardado es la suma de los pagos vigentes y repetir una petición devuelve su pago. Solo con
 * RACE_DATABASE_URL (BD desechable ya migrada); con RACE_DATABASE_REQUIRED=1 su ausencia hace fallar la
 * suite. Datos 100 % ficticios.
 */
const url = process.env.RACE_DATABASE_URL;
if (process.env.RACE_DATABASE_REQUIRED === '1' && !url) {
  throw new Error('RACE_DATABASE_REQUIRED=1 pero RACE_DATABASE_URL no está definida: el test de pagos simultáneos no puede omitirse aquí.');
}
const describeDb = url ? describe : describe.skip;
jest.setTimeout(120_000);

const ROUNDS = 30;
const TOTAL = 10_000;

describeDb('Pagos de un cobro (PostgreSQL real)', () => {
  const run = `pagos-${Date.now()}`;
  let prisma: PrismaClient;
  let billing: BillingService;
  let ws: string; let otherWs: string; let userId: string; let patientId: string; let otherPatientId: string;
  let actor: any;
  let seq = 0;
  let failAudit = false;

  beforeAll(async () => {
    prisma = new PrismaClient({ datasourceUrl: url });
    ws = (await prisma.workspace.create({ data: { name: `Consulta ${run}` } })).id;
    otherWs = (await prisma.workspace.create({ data: { name: `Otra consulta ${run}` } })).id;
    userId = (await prisma.user.create({ data: { email: `${run}@example.test`, passwordHash: 'x', firstName: 'Titular', lastName: 'Ficticia' } })).id;
    patientId = (await prisma.patient.create({ data: { workspaceId: ws, firstName: 'Paciente', lastName: 'Ficticio' } })).id;
    otherPatientId = (await prisma.patient.create({ data: { workspaceId: otherWs, firstName: 'Paciente', lastName: 'Ajeno' } })).id;
    actor = { sub: userId, role: 'OWNER', workspaceId: ws };
    billing = new BillingService(prisma.$extends({ query: { auditLog: { async create({ args, query }) {
      if (failAudit) throw new Error('fallo ficticio');
      return query(args);
    } } } }) as any);
  });

  afterEach(() => { failAudit = false; });

  afterAll(async () => {
    if (prisma && ws) {
      const inRun = { workspaceId: { in: [ws, otherWs] } };
      await prisma.payment.deleteMany({ where: inRun });
      await prisma.invoice.deleteMany({ where: inRun });
      await prisma.auditLog.deleteMany({ where: inRun });
      await prisma.patient.deleteMany({ where: inRun });
      await prisma.user.deleteMany({ where: { id: userId } });
      await prisma.workspace.deleteMany({ where: { id: { in: [ws, otherWs] } } });
    }
    await prisma?.$disconnect();
  });

  const invoice = async (workspaceId = ws) => (await prisma.invoice.create({ data: {
    workspaceId, patientId: workspaceId === ws ? patientId : otherPatientId, sequence: ++seq, invoiceNumber: `COB-${run}-${seq}`,
    status: 'ISSUED', issueDate: new Date(), subtotalCents: TOTAL, totalCents: TOTAL, createdById: userId,
  } })).id;
  const pay = (invoiceId: string, amountCents: number, idempotencyKey?: string, method = 'CARD') =>
    billing.recordPayment(ws, actor, { invoiceId, amountCents, method, idempotencyKey } as any) as Promise<any>;
  const reverse = (paymentId: string) => billing.reversePayment(ws, actor, paymentId, 'Motivo ficticio') as Promise<any>;
  const state = async (id: string) => {
    const { status, paidCents, payments } = await prisma.invoice.findUniqueOrThrow({ where: { id }, include: { payments: { where: { reversedAt: null } } } });
    return { status, paidCents, active: payments.reduce((sum, p) => sum + p.amountCents, 0), count: payments.length };
  };
  const expected = (active: number) => (active === 0 ? 'ISSUED' : active === TOTAL ? 'PAID' : 'PARTIALLY_PAID');
  const statuses = (results: PromiseSettledResult<any>[]) => results.map((r) => (r.status === 'fulfilled' ? 200 : r.reason?.status ?? 500)).sort();

  /** Rondas en las que lo guardado no cuadra: saldo distinto de la suma, estado que no toca o total superado. */
  async function inconsistent(round: (id: string) => Promise<unknown>) {
    let bad = 0;
    for (let i = 0; i < ROUNDS; i++) {
      const id = await invoice();
      await round(id);
      const s = await state(id);
      const consistent = s.active <= TOTAL && s.paidCents === s.active && (s.status === 'VOID' ? s.active === 0 : s.status === expected(s.active));
      if (!consistent) bad++;
    }
    return bad;
  }

  it('dos pagos distintos del total a la vez: solo entra uno', async () => {
    let accepted = 0;
    const bad = await inconsistent(async (id) => { accepted += statuses(await Promise.allSettled([pay(id, TOTAL), pay(id, TOTAL)])).filter((s) => s === 200).length; });
    expect({ bad, accepted }).toEqual({ bad: 0, accepted: ROUNDS });
  });

  it('dos pagos parciales a la vez: el saldo guardado es la suma de los dos', async () => {
    expect(await inconsistent((id) => Promise.allSettled([pay(id, 3_000), pay(id, 4_000)]))).toBe(0);
  });

  it('dos reversiones a la vez: el saldo guardado cuadra', async () => {
    expect(await inconsistent(async (id) => {
      const [a, b] = [await pay(id, 6_000), await pay(id, 4_000)];
      await Promise.all([reverse(a.id), reverse(b.id)]);
    })).toBe(0);
  });

  it('un pago y una reversión a la vez: el saldo guardado cuadra', async () => {
    expect(await inconsistent(async (id) => {
      const a = await pay(id, 6_000);
      await Promise.allSettled([reverse(a.id), pay(id, 4_000)]);
    })).toBe(0);
  });

  it('un pago y la anulación a la vez: nunca queda anulado con pagos ni se reactiva', async () => {
    expect(await inconsistent(async (id) => {
      const [paid, voided] = await Promise.allSettled([pay(id, 4_000), billing.void(ws, actor, id, 'Motivo ficticio')]);
      expect(statuses([paid, voided])).toEqual([200, 400]);
    })).toBe(0);
  });

  it('repetir el pago que liquidó el cobro devuelve ese pago, sin otro ni otra auditoría', async () => {
    const id = await invoice();
    const first = await pay(id, TOTAL, `${id}-a`);
    const again = await pay(id, TOTAL, `${id}-a`);
    expect(again.id).toBe(first.id);
    expect(await state(id)).toEqual({ status: 'PAID', paidCents: TOTAL, active: TOTAL, count: 1 });
    expect(await prisma.auditLog.count({ where: { workspaceId: ws, action: 'PAYMENT_RECORDED', entityId: first.id } })).toBe(1);
  });

  it('repetir un pago parcial cuando ya no queda saldo para él también lo devuelve', async () => {
    const id = await invoice();
    const first = await pay(id, 6_000, `${id}-a`);
    expect((await pay(id, 6_000, `${id}-a`)).id).toBe(first.id);
    expect((await state(id)).count).toBe(1);
  });

  it('la misma petición dos veces a la vez: un solo pago y las dos lo reciben', async () => {
    let same = 0;
    const bad = await inconsistent(async (id) => {
      const results = await Promise.allSettled([pay(id, TOTAL, `${id}-a`), pay(id, TOTAL, `${id}-a`)]);
      if (results.every((r) => r.status === 'fulfilled') && (results[0] as any).value.id === (results[1] as any).value.id) same++;
    });
    expect({ bad, same }).toEqual({ bad: 0, same: ROUNDS });
  });

  it('la misma clave para otra operación: 400, también a la vez sobre dos cobros', async () => {
    const id = await invoice();
    await pay(id, 5_000, `${id}-a`);
    for (const attempt of [() => pay(id, 4_000, `${id}-a`), () => pay(id, 5_000, `${id}-a`, 'CASH')]) await expect(attempt()).rejects.toMatchObject({ status: 400 });
    for (let i = 0; i < ROUNDS; i++) {
      const [a, b] = [await invoice(), await invoice()];
      expect(statuses(await Promise.allSettled([pay(a, 5_000, `${a}-x`), pay(b, 5_000, `${a}-x`)]))).toEqual([200, 400]);
    }
  });

  it('repetir la clave de un pago ya revertido lo devuelve revertido y no cobra de nuevo', async () => {
    const id = await invoice();
    const first = await pay(id, 5_000, `${id}-a`);
    await reverse(first.id);
    expect(await pay(id, 5_000, `${id}-a`)).toMatchObject({ id: first.id, reversedAt: expect.any(Date) });
    expect(await state(id)).toEqual({ status: 'ISSUED', paidCents: 0, active: 0, count: 0 });
  });

  it('dos veces la misma reversión a la vez: solo una entra', async () => {
    const id = await invoice();
    const { id: paymentId } = await pay(id, 5_000);
    expect(statuses(await Promise.allSettled([reverse(paymentId), reverse(paymentId)]))).toEqual([200, 400]);
    expect(await state(id)).toEqual({ status: 'ISSUED', paidCents: 0, active: 0, count: 0 });
  });

  it('cobro de otro espacio: 404 y no cambia; la misma clave en otro espacio no interfiere', async () => {
    const [mine, foreign] = [await invoice(), await invoice(otherWs)];
    await expect(pay(foreign, 5_000)).rejects.toMatchObject({ status: 404 });
    expect((await state(foreign)).count).toBe(0);
    await billing.recordPayment(otherWs, { ...actor, workspaceId: otherWs }, { invoiceId: foreign, amountCents: 5_000, method: 'CARD', idempotencyKey: `${mine}-a` } as any);
    await pay(mine, 5_000, `${mine}-a`);
    expect((await state(mine)).count).toBe(1);
  });

  it('si la auditoría falla, ni el pago ni la reversión se guardan', async () => {
    const id = await invoice();
    const first = await pay(id, 5_000);
    const before = await state(id);
    failAudit = true;
    await expect(pay(id, 5_000)).rejects.toThrow('fallo ficticio');
    await expect(reverse(first.id)).rejects.toThrow('fallo ficticio');
    expect(await state(id)).toEqual(before);
  });

  describe('fecha del pago', () => {
    const DAY = 86_400_000;
    const TZ = 'Europe/Madrid';
    const payOn = (invoiceId: string, paidAt: string | undefined, idempotencyKey?: string, amountCents = 5_000) =>
      billing.recordPayment(ws, actor, { invoiceId, amountCents, method: 'CARD', paidAt, idempotencyKey } as any) as Promise<any>;
    const day = (daysAgo: number) => dayIn(new Date(Date.now() - daysAgo * DAY), TZ);
    const audit = async (paymentId: string) => (await prisma.auditLog.findFirstOrThrow({ where: { workspaceId: ws, action: 'PAYMENT_RECORDED', entityId: paymentId } })).metadata;

    it('un día pasado se guarda en ese día y consta en la auditoría; la fecha de emisión no cambia', async () => {
      const id = await invoice();
      const { issueDate } = await prisma.invoice.findUniqueOrThrow({ where: { id } });
      const payment = await payOn(id, day(3));
      expect(dayIn(payment.paidAt, TZ)).toBe(day(3));
      expect(Date.now() - payment.createdAt.getTime()).toBeLessThan(60_000);
      expect(await audit(payment.id)).toEqual({ invoiceId: id, amountCents: 5_000, method: 'CARD', paidOn: day(3) });
      expect((await prisma.invoice.findUniqueOrThrow({ where: { id } })).issueDate).toEqual(issueDate);
    });

    it.each(['hoy', 'sin fecha'])('%s: queda la hora de ahora', async (which) => {
      const before = Date.now();
      const payment = await payOn(await invoice(), which === 'hoy' ? day(0) : undefined);
      expect(payment.paidAt.getTime()).toBeGreaterThanOrEqual(before);
      expect(payment.paidAt.getTime()).toBeLessThanOrEqual(Date.now());
    });

    it.each([
      ['mañana', () => day(-1), 'PAYMENT_DATE_IN_FUTURE'],
      ['hace más de un año', () => day(370), 'PAYMENT_DATE_TOO_OLD'],
      ['un día que no existe', () => '2026-02-30', 'PAYMENT_DATE_INVALID'],
    ])('%s: 400 y no se guarda nada', async (_, value, code) => {
      const id = await invoice();
      await expect(payOn(id, value())).rejects.toMatchObject({ status: 400, response: { code } });
      expect(await state(id)).toEqual({ status: 'ISSUED', paidCents: 0, active: 0, count: 0 });
    });

    it('«hoy» es el del espacio, no el del servidor', async () => {
      // Dos zonas separadas 25 h: siempre están en días distintos.
      const id = await invoice();
      const ahead = dayIn(new Date(), 'Pacific/Kiritimati');
      try {
        await prisma.workspace.update({ where: { id: ws }, data: { timeZone: 'Pacific/Pago_Pago' } });
        await expect(payOn(id, ahead)).rejects.toMatchObject({ response: { code: 'PAYMENT_DATE_IN_FUTURE' } });
        await prisma.workspace.update({ where: { id: ws }, data: { timeZone: 'Pacific/Kiritimati' } });
        await expect(payOn(id, ahead)).resolves.toMatchObject({ amountCents: 5_000 });
      } finally {
        await prisma.workspace.update({ where: { id: ws }, data: { timeZone: TZ } });
      }
    });

    it('repetir con la misma clave y fecha devuelve el pago; con otra fecha, 400', async () => {
      const id = await invoice();
      const first = await payOn(id, day(2), `${id}-f`);
      await expect(payOn(id, day(2), `${id}-f`)).resolves.toMatchObject({ id: first.id });
      await expect(payOn(id, undefined, `${id}-f`)).resolves.toMatchObject({ id: first.id });
      await expect(payOn(id, day(1), `${id}-f`)).rejects.toMatchObject({ status: 400 });
      expect((await state(id)).count).toBe(1);
    });
  });
});
