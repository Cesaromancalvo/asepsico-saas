import { decryptField } from '../src/common/crypto/field-encryption';
import { buildCounters, toEntry, type WaitlistRow } from '../src/platform/platform-waitlist.view';
import { WAITLIST_CSV_COLUMNS, WAITLIST_CSV_COLUMNS_WITH_PHONE, waitlistCsv } from '../src/waitlist/waitlist-admin';
import { issueFormToken } from '../src/waitlist/waitlist-crypto';
import { WAITLIST_NOTIFY_SPACE_SUBJECT, WAITLIST_NOTIFY_SUBJECT, WaitlistNotifier, waitlistNotifyBody } from '../src/waitlist/waitlist-notifier';
import { waitlistRoute } from '../src/waitlist/waitlist-route';
import { WaitlistService } from '../src/waitlist/waitlist.service';
import {
  ACCEPTED_WAITLIST_PRIVACY_POLICY_VERSIONS, CURRENT_WAITLIST_PRIVACY_POLICY_VERSION, WAITLIST_POLICY_TRANSITIONS,
  assertWaitlistConfig, isWaitlistPolicyVersionAccepted,
} from '../src/waitlist/waitlist.config';

/**
 * Política lista-espera-v8 (oferta «Pide tu espacio de prueba», 20/12/2026). Datos 100 % ficticios.
 *  - v8 vigente: teléfono opcional (con él PHONE_AND_EMAIL, sin él EMAIL_ONLY y phone null).
 *  - Ruta derivada de `situation`: SELF_EMPLOYED/PRACTICE = solicitud de espacio; STUDENT/OTHER = lista.
 *  - v7 solo en transición (WAITLIST_V7_ACCEPTED_UNTIL, máx. 7 días, tope fijo 31/12/2026), con sus
 *    reglas (teléfono obligatorio) y siempre ruta WAITLIST.
 *  - El aviso al Jefe dice la ruta (recuentos), nunca datos de la persona.
 */

const EMAIL = 'v8.ficticia@example.test';
const NAME = 'Profesional Ficticia Ocho';
const PHONE = '612 000 888';
const DAY = 24 * 60 * 60_000;
const ENV_VAR = 'WAITLIST_V7_ACCEPTED_UNTIL';
const previous = process.env[ENV_VAR];

const body = (overrides: Record<string, unknown> = {}) => ({
  name: NAME, email: EMAIL, situation: 'SELF_EMPLOYED', privacyAccepted: true,
  privacyPolicyVersion: 'lista-espera-v8', formToken: issueFormToken(Date.now() - 10_000), ...overrides,
}) as any;

function setup() {
  const prisma: any = { waitlistEntry: { create: jest.fn(async () => ({ id: 'w-1' })), count: jest.fn(async () => 3) } };
  const notifier = { notifyNewEntry: jest.fn() } as unknown as WaitlistNotifier;
  return { prisma, notifier, service: new WaitlistService(prisma, notifier) };
}

/** Solo Date queda falso. */
const freezeDate = (iso: string) => jest.useFakeTimers({
  now: new Date(iso),
  doNotFake: ['hrtime', 'nextTick', 'performance', 'queueMicrotask', 'requestAnimationFrame', 'cancelAnimationFrame', 'requestIdleCallback', 'cancelIdleCallback', 'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'],
});

afterEach(() => {
  jest.useRealTimers();
  if (previous === undefined) delete process.env[ENV_VAR];
  else process.env[ENV_VAR] = previous;
});

describe('lista-espera-v8: versiones', () => {
  it('la vigente es la v8 y la v7 es la única en transición', () => {
    expect(CURRENT_WAITLIST_PRIVACY_POLICY_VERSION).toBe('lista-espera-v8');
    expect([...ACCEPTED_WAITLIST_PRIVACY_POLICY_VERSIONS]).toEqual(['lista-espera-v7', 'lista-espera-v8']);
    expect(Object.keys(WAITLIST_POLICY_TRANSITIONS)).toEqual(['lista-espera-v7']);
    expect(WAITLIST_POLICY_TRANSITIONS['lista-espera-v7'].hardEnd.toISOString()).toBe('2026-12-31T22:59:59.000Z');
  });

  it('v7: retirada sin variable, aceptada antes de su fin y del tope fijo, nunca después', () => {
    const now = new Date('2026-12-23T10:00:00+01:00');
    expect(isWaitlistPolicyVersionAccepted('lista-espera-v7', now, {})).toBe(false);
    expect(isWaitlistPolicyVersionAccepted('lista-espera-v7', now, { [ENV_VAR]: 'mal escrita' })).toBe(false);
    expect(isWaitlistPolicyVersionAccepted('lista-espera-v7', now, { [ENV_VAR]: '2026-12-29T23:59:59+01:00' })).toBe(true);
    expect(isWaitlistPolicyVersionAccepted('lista-espera-v7', new Date('2026-12-30T00:00:00+01:00'), { [ENV_VAR]: '2026-12-29T23:59:59+01:00' })).toBe(false);
    // Variable movida más allá del tope: el tope manda.
    expect(isWaitlistPolicyVersionAccepted('lista-espera-v7', new Date('2027-01-01T00:00:01+01:00'), { [ENV_VAR]: '2027-01-05T23:59:59+01:00' })).toBe(false);
    expect(isWaitlistPolicyVersionAccepted('lista-espera-v8', now, {})).toBe(true);
  });

  it('assertWaitlistConfig: la variable de la v7 mal escrita o a más de 7 días impide arrancar; sin ella o pasada, no', () => {
    const base: NodeJS.ProcessEnv = { NODE_ENV: 'production', WAITLIST_SECRET: 'x'.repeat(40) };
    const now = new Date('2026-12-22T12:00:00+01:00');
    expect(() => assertWaitlistConfig(base, now)).not.toThrow();
    expect(() => assertWaitlistConfig({ ...base, [ENV_VAR]: '2026-12-29T11:00:00+01:00' }, now)).not.toThrow();
    expect(() => assertWaitlistConfig({ ...base, [ENV_VAR]: '2026-12-01T00:00:00+01:00' }, now)).not.toThrow();
    expect(() => assertWaitlistConfig({ ...base, [ENV_VAR]: new Date(now.getTime() + 8 * DAY).toISOString() }, now)).toThrow(/WAITLIST_V7_ACCEPTED_UNTIL/);
    let error: any;
    try { assertWaitlistConfig({ ...base, [ENV_VAR]: 'valor-ficticio-raro' }, now); } catch (e) { error = e; }
    expect(error?.message).toContain(ENV_VAR);
    expect(error?.message).not.toContain('valor-ficticio-raro');
  });
});

describe('lista-espera-v8: ruta derivada de situation', () => {
  it.each([
    ['lista-espera-v8', 'SELF_EMPLOYED', 'SPACE_REQUEST'],
    ['lista-espera-v8', 'PRACTICE', 'SPACE_REQUEST'],
    ['lista-espera-v8', 'STUDENT', 'WAITLIST'],
    ['lista-espera-v8', 'OTHER', 'WAITLIST'],
    ['lista-espera-v8', null, 'WAITLIST'],
    ['lista-espera-v7', 'SELF_EMPLOYED', 'WAITLIST'],
    ['lista-espera-v7', 'PRACTICE', 'WAITLIST'],
    ['lista-espera-v4', 'SELF_EMPLOYED', 'WAITLIST'],
  ])('%s + %s → %s', (version, situation, route) => {
    expect(waitlistRoute(version, situation)).toBe(route);
  });
});

describe('lista-espera-v8: alta (teléfono opcional) y aviso con la ruta', () => {
  it.each([['sin phone', undefined], ['cadena vacía', '']])('%s → EMAIL_ONLY y phone null', async (_label, phone) => {
    const { prisma, service } = setup();
    await service.submit(body({ phone }));
    const { data } = prisma.waitlistEntry.create.mock.calls[0][0];
    expect(data.phone).toBeNull();
    expect(data.contactPreference).toBe('EMAIL_ONLY');
    expect(data.privacyPolicyVersion).toBe('lista-espera-v8');
  });

  it('con teléfono → cifrado en E.164 y PHONE_AND_EMAIL', async () => {
    const { prisma, service } = setup();
    await service.submit(body({ phone: PHONE }));
    const { data } = prisma.waitlistEntry.create.mock.calls[0][0];
    expect(data.phone).toMatch(/^enc:v[12]:/);
    expect(decryptField(data.phone)).toBe('+34612000888');
    expect(data.contactPreference).toBe('PHONE_AND_EMAIL');
  });

  it('teléfono mal escrito → 400 WAITLIST_PHONE_INVALID sin crear ni devolver el valor', async () => {
    const { prisma, service } = setup();
    const error: any = await service.submit(body({ phone: '512345678' })).catch((e) => e);
    expect(error.getResponse().code).toBe('WAITLIST_PHONE_INVALID');
    expect(JSON.stringify(error.getResponse())).not.toContain('512345678');
    expect(prisma.waitlistEntry.create).not.toHaveBeenCalled();
  });

  it('contactPreference con la v8 → 400 WAITLIST_CONTACT_PREFERENCE_NOT_OFFERED', async () => {
    const { prisma, service } = setup();
    const error: any = await service.submit(body({ contactPreference: 'EMAIL_ONLY' })).catch((e) => e);
    expect(error.getResponse().code).toBe('WAITLIST_CONTACT_PREFERENCE_NOT_OFFERED');
    expect(prisma.waitlistEntry.create).not.toHaveBeenCalled();
  });

  it.each([['SELF_EMPLOYED', 'SPACE_REQUEST'], ['PRACTICE', 'SPACE_REQUEST'], ['STUDENT', 'WAITLIST'], ['OTHER', 'WAITLIST']])('situation %s → aviso con ruta %s', async (situation, route) => {
    const { notifier, service } = setup();
    await service.submit(body({ situation }));
    expect(notifier.notifyNewEntry).toHaveBeenCalledWith(route);
  });

  it('v7 en transición: teléfono obligatorio, PHONE_AND_EMAIL y siempre ruta WAITLIST aunque ejerza', async () => {
    freezeDate('2026-12-23T10:00:00+01:00');
    process.env[ENV_VAR] = '2026-12-29T23:59:59+01:00';
    const { prisma, notifier, service } = setup();
    const missing: any = await service.submit(body({ privacyPolicyVersion: 'lista-espera-v7' })).catch((e) => e);
    expect(missing.getResponse().code).toBe('WAITLIST_PHONE_REQUIRED');
    await service.submit(body({ privacyPolicyVersion: 'lista-espera-v7', phone: PHONE }));
    expect(prisma.waitlistEntry.create.mock.calls[0][0].data.contactPreference).toBe('PHONE_AND_EMAIL');
    expect(prisma.waitlistEntry.create.mock.calls[0][0].data.privacyPolicyVersion).toBe('lista-espera-v7');
    expect(notifier.notifyNewEntry).toHaveBeenCalledWith('WAITLIST');
  });

  it('v7 fuera de la transición → 400 WAITLIST_POLICY_VERSION_RETIRED', async () => {
    delete process.env[ENV_VAR];
    const { prisma, service } = setup();
    const error: any = await service.submit(body({ privacyPolicyVersion: 'lista-espera-v7', phone: PHONE })).catch((e) => e);
    expect(error.getResponse().code).toBe('WAITLIST_POLICY_VERSION_RETIRED');
    expect(prisma.waitlistEntry.create).not.toHaveBeenCalled();
  });
});

describe('Aviso al Jefe: dice la ruta, sin datos de nadie', () => {
  it('cuerpo con el recuento por ruta', () => {
    const text = waitlistNotifyBody({ spaceRequests: 2, waitlist: 1 }, 9, new Date('2026-12-22T10:00:00Z'));
    expect(text).toContain('Hay 3 altas nuevas');
    expect(text).toContain('Solicitud de espacio de prueba (pasa consulta): 2 solicitudes.');
    expect(text).toContain('Lista de espera (todavía no ejerce o no en España, o formulario anterior): 1 alta.');
    expect(text).toContain('Total activas: 9');
  });

  it('asunto: solicitud de espacio si hay alguna; si no, el genérico', async () => {
    jest.useFakeTimers();
    const send = jest.fn(async () => undefined);
    const mail: any = { isConfigured: () => true, sendInternal: send };
    const env = { WAITLIST_NOTIFY_ENABLED: 'true', WAITLIST_NOTIFY_TO: 'jefe.ficticio@example.test' } as NodeJS.ProcessEnv;
    const notifier = new WaitlistNotifier({ waitlistEntry: { count: jest.fn(async () => 4) } } as any, mail, env);
    notifier.notifyNewEntry('WAITLIST');
    await jest.advanceTimersByTimeAsync(0);
    expect((send.mock.calls[0] as any[])[0].subject).toBe(WAITLIST_NOTIFY_SUBJECT);
    notifier.notifyNewEntry('SPACE_REQUEST');
    notifier.notifyNewEntry('WAITLIST');
    await jest.advanceTimersByTimeAsync(10 * 60_000);
    const second = (send.mock.calls[1] as any[])[0];
    expect(second.subject).toBe(WAITLIST_NOTIFY_SPACE_SUBJECT);
    expect(second.text).toContain('Hay 2 altas nuevas');
    expect(second.text).toContain('(pasa consulta): 1 solicitud.');
    expect(notifier.pendingCount()).toBe(0);
    notifier.onModuleDestroy();
  });
});

describe('Panel y export: la ruta se deriva, no se guarda', () => {
  const row = (overrides: Partial<WaitlistRow> = {}): WaitlistRow => ({
    id: 'cl0000000000000000000008', createdAt: new Date('2026-12-22T10:00:00Z'), name: null, email: null, phone: null,
    situation: 'PRACTICE', professionalsCount: null, tools: null, source: null, privacyPolicyVersion: 'lista-espera-v8',
    commercialConsentRequested: false, commercialConsentRequestedAt: null, commercialConsent: false, commercialConsentAt: null,
    commercialConsentWithdrawnAt: null, ...overrides,
  });

  it('el panel expone route y el contador byRoute', () => {
    const entries = [row(), row({ situation: 'STUDENT' }), row({ privacyPolicyVersion: 'lista-espera-v7', situation: 'SELF_EMPLOYED' })].map(toEntry);
    expect(entries.map((e) => e.route)).toEqual(['SPACE_REQUEST', 'WAITLIST', 'WAITLIST']);
    expect(buildCounters(entries, new Date('2026-12-22T12:00:00Z')).byRoute).toEqual({ SPACE_REQUEST: 1, WAITLIST: 2 });
  });

  it('el CSV lleva la columna route (también con teléfono)', () => {
    expect(WAITLIST_CSV_COLUMNS).toContain('route');
    expect(WAITLIST_CSV_COLUMNS_WITH_PHONE).toContain('route');
    const { csv } = waitlistCsv([{ situation: 'SELF_EMPLOYED', privacyPolicyVersion: 'lista-espera-v8' }, { situation: 'OTHER', privacyPolicyVersion: 'lista-espera-v8' }]);
    const [header, first, second] = csv.trim().split('\r\n');
    const i = header.split(',').indexOf('route');
    expect(first.split(',')[i]).toBe('SPACE_REQUEST');
    expect(second.split(',')[i]).toBe('WAITLIST');
  });
});
