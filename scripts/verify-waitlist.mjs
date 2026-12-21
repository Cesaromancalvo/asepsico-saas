// Verificación mínima contra PostgreSQL real de la lista de espera pública
// (POST /api/v1/public/waitlist). Datos 100 % ficticios. SOLO para BD desechables.
//
// Comprueba: form-token, alta 202 guardada cifrada (sin nombre ni email en claro), alta repetida
// 202 sin tocar la fila, 3 altas simultáneas del mismo email → una sola fila, sin Origin → 403,
// text/plain → 415, envío demasiado rápido → 400 y sexto envío desde la misma IP → 429.
// Política lista-espera-v8 (vigente): teléfono opcional (si llega y no es válido → 400
// WAITLIST_PHONE_INVALID; con teléfono se guarda PHONE_AND_EMAIL) y sin preferencia (con
// contactPreference → 400 WAITLIST_CONTACT_PREFERENCE_NOT_OFFERED). La v7 sin WAITLIST_V7_ACCEPTED_UNTIL
// (la CI no la pone) → 400 WAITLIST_POLICY_VERSION_RETIRED. La v5 y la v6 retiradas (400 WAITLIST_POLICY_VERSION_RETIRED, sin filas) con
// cualquier forma; la CI lo repite con WAITLIST_V6_ACCEPTED_UNTIL aún puesta, que la API ignora.
// Al terminar borra las filas que ha creado.
//
// Requisitos: API local con TRUST_PROXY=loopback (cada bloque usa una IP de cliente distinta vía
// X-Forwarded-For para no consumir el cupo de los demás), WAITLIST_ALLOWED_ORIGINS vacío o con
// WAITLIST_ORIGIN, y DATABASE_URL de la misma BD.
// Variables: ASEPSICO_API_URL, DATABASE_URL, WAITLIST_ORIGIN (por defecto https://asepsico.es).
// Nunca imprime los datos enviados ni el contenido de la BD.
import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';

const API = process.env.ASEPSICO_API_URL || 'http://127.0.0.1:4000/api/v1';
const ORIGIN = process.env.WAITLIST_ORIGIN || 'https://asepsico.es';
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);
if (!LOCAL_HOSTS.has(new URL(API).hostname)) throw new Error('Solo contra una API local sobre una BD desechable');
if (!process.env.DATABASE_URL) throw new Error('Falta DATABASE_URL (la misma BD desechable que usa la API)');

const requireFromApi = createRequire(new URL('../apps/api/package.json', import.meta.url));
const { PrismaClient } = requireFromApi('@prisma/client');
const prisma = new PrismaClient();

const URL_WAITLIST = `${API}/public/waitlist`;
const run = randomBytes(4).toString('hex');
const NAME = `Persona Ficticia CI ${run}`;
const EMAIL = `ci.ficticia.${run}@example.com`;
const EMAIL_CONC = `ci.concurrente.${run}@example.com`;
let ipCounter = 0;
const nextIp = () => `203.0.113.${(ipCounter++ % 250) + 1}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let previousIds = null; // filas que ya existían: nunca se borran

function assert(cond, message) {
  if (!cond) throw new Error(message);
  console.log(`OK  ${message}`);
}

async function formToken(ip) {
  const res = await fetch(`${URL_WAITLIST}/form-token`, { headers: { origin: ORIGIN, 'x-forwarded-for': ip } });
  if (res.status !== 200) throw new Error(`form-token devolvió ${res.status}`);
  const json = await res.json();
  return { token: json.formToken, minSeconds: json.minSeconds };
}

function payload(token, extra = {}) {
  return {
    name: NAME, email: EMAIL, situation: 'SELF_EMPLOYED', tools: 'Agenda ficticia de CI', professionalsCount: 1,
    source: 'NOT_SAID', privacyAccepted: true, privacyPolicyVersion: 'lista-espera-v8', phone: '+34 600 000 001',
    formToken: token, ...extra,
  };
}

async function post(body, { ip, origin = ORIGIN, type = 'application/json' }) {
  const headers = { 'content-type': type, 'x-forwarded-for': ip };
  if (origin) headers.origin = origin;
  const res = await fetch(URL_WAITLIST, { method: 'POST', headers, body: JSON.stringify(body) });
  await res.arrayBuffer();
  return res.status;
}

/** Igual que post, pero devuelve también el code de la API (nunca se imprime el cuerpo enviado). */
async function postCode(body, ip) {
  const res = await fetch(URL_WAITLIST, { method: 'POST', headers: { 'content-type': 'application/json', origin: ORIGIN, 'x-forwarded-for': ip }, body: JSON.stringify(body) });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, code: json && json.code };
}

const rowByMarker = async (marker) => {
  const rows = (await prisma.waitlistEntry.findMany()).filter((r) => !previousIds.has(r.id));
  // El email está cifrado: se localiza la fila por orden de creación respecto a las anteriores.
  return rows.sort((a, b) => a.createdAt - b.createdAt).at(marker);
};

async function main() {
  previousIds = new Set((await prisma.waitlistEntry.findMany({ select: { id: true } })).map((r) => r.id));
  const before = previousIds.size;

  // Bloque A (una IP): alta, repetida y 3 simultáneas = 5 envíos; el sexto → 429.
  const ipA = nextIp();
  const tokens = [];
  for (let i = 0; i < 6; i++) tokens.push(await formToken(ipA));
  await sleep((tokens[0].minSeconds + 0.5) * 1000);

  assert((await post(payload(tokens[0].token), { ip: ipA })) === 202, 'alta nueva → 202');
  const fresh = (await prisma.waitlistEntry.findMany()).filter((r) => !previousIds.has(r.id));
  assert((await prisma.waitlistEntry.count()) === before + 1, 'la alta crea exactamente una fila');
  const serialized = JSON.stringify(fresh);
  assert(fresh.length === 1 && /^enc:v\d:/.test(fresh[0].name ?? '') && /^enc:v\d:/.test(fresh[0].email ?? '') && !serialized.includes(NAME) && !serialized.includes(EMAIL), 'nombre y email cifrados en la BD (nada en claro)');
  const snapshot = JSON.stringify(await prisma.waitlistEntry.findMany({ orderBy: { id: 'asc' } }));

  assert((await post(payload(tokens[1].token, { name: 'Otro Nombre Ficticio', situation: 'PRACTICE' }), { ip: ipA })) === 202, 'alta repetida → 202');
  assert(JSON.stringify(await prisma.waitlistEntry.findMany({ orderBy: { id: 'asc' } })) === snapshot, 'la alta repetida no cambia la fila');

  const statuses = await Promise.all([2, 3, 4].map((i) => post(payload(tokens[i].token, { email: EMAIL_CONC }), { ip: ipA })));
  assert(statuses.every((s) => s === 202), `3 altas simultáneas → 202 (${statuses.join(',')})`);
  assert((await prisma.waitlistEntry.count()) === before + 2, 'las altas simultáneas dejan una sola fila');

  const sixth = await post(payload(tokens[5].token, { email: `ci.sexta.${run}@example.com` }), { ip: ipA });
  assert(sixth === 429, `sexto envío desde la misma IP → 429 (${sixth})`);

  // Bloque B (otra IP): rechazos que no deben crear filas.
  const ipB = nextIp();
  const fast = await formToken(ipB);
  assert((await post(payload(fast.token, { email: `ci.rapida.${run}@example.com` }), { ip: ipB })) === 400, 'envío demasiado rápido → 400');
  assert((await post(payload(tokens[0].token), { ip: ipB, origin: null })) === 403, 'sin Origin → 403');
  assert((await post(payload(tokens[0].token), { ip: ipB, type: 'text/plain' })) === 415, 'text/plain → 415');
  assert((await prisma.waitlistEntry.count()) === before + 2, 'los envíos rechazados no crean filas');
  assert((await rowByMarker(0)).contactPreference === 'PHONE_AND_EMAIL' && /^enc:v\d:/.test((await rowByMarker(0)).phone ?? ''), 'v8 con teléfono → PHONE_AND_EMAIL y teléfono cifrado');

  // Bloque C (otra IP, 3 envíos): reglas de la v8 y la v7 sin transición.
  const ipC = nextIp();
  const tc = [await formToken(ipC), await formToken(ipC), await formToken(ipC)];
  await sleep((tc[0].minSeconds + 0.5) * 1000);
  let res = await postCode(payload(tc[0].token, { email: `ci.v8-tel-malo.${run}@example.com`, phone: '900 123 456' }), ipC);
  assert(res.status === 400 && res.code === 'WAITLIST_PHONE_INVALID', `v8 con teléfono no válido → 400 WAITLIST_PHONE_INVALID (${res.status} ${res.code})`);
  res = await postCode(payload(tc[1].token, { email: `ci.v8-pref.${run}@example.com`, contactPreference: 'PHONE_AND_EMAIL' }), ipC);
  assert(res.status === 400 && res.code === 'WAITLIST_CONTACT_PREFERENCE_NOT_OFFERED', `v8 con contactPreference → 400 WAITLIST_CONTACT_PREFERENCE_NOT_OFFERED (${res.status} ${res.code})`);
  res = await postCode(payload(tc[2].token, { email: `ci.v7.${run}@example.com`, privacyPolicyVersion: 'lista-espera-v7' }), ipC);
  assert(res.status === 400 && res.code === 'WAITLIST_POLICY_VERSION_RETIRED', `v7 sin transición → 400 WAITLIST_POLICY_VERSION_RETIRED (${res.status} ${res.code})`);
  assert((await prisma.waitlistEntry.count()) === before + 2, 'los rechazos de la v8 y la v7 no crean filas');

  // Bloque D (otra IP, 3 envíos): la v6 retirada, con las formas que enviaba su formulario.
  const ipD = nextIp();
  const td = [await formToken(ipD), await formToken(ipD), await formToken(ipD)];
  await sleep((td[0].minSeconds + 0.5) * 1000);
  const v6EmailOnly = (token, extra = {}) => { const { phone: _p, ...b } = payload(token, { email: `ci.v6-solo-email.${run}@example.com`, privacyPolicyVersion: 'lista-espera-v6', contactPreference: 'EMAIL_ONLY', ...extra }); return b; };
  const { contactPreference: _c6, ...v6NoPref } = v6EmailOnly(td[0].token, { email: `ci.v6-sin-pref.${run}@example.com` });
  res = await postCode(v6NoPref, ipD);
  assert(res.status === 400 && res.code === 'WAITLIST_POLICY_VERSION_RETIRED', `v6 sin preferencia → 400 WAITLIST_POLICY_VERSION_RETIRED (${res.status} ${res.code})`);
  res = await postCode({ ...v6EmailOnly(td[1].token), contactPreference: 'PHONE_AND_EMAIL', phone: '+34 600 000 002' }, ipD);
  assert(res.status === 400 && res.code === 'WAITLIST_POLICY_VERSION_RETIRED', `v6 «Por teléfono y por email» con teléfono → 400 WAITLIST_POLICY_VERSION_RETIRED (${res.status} ${res.code})`);
  res = await postCode(v6EmailOnly(td[2].token), ipD);
  assert(res.status === 400 && res.code === 'WAITLIST_POLICY_VERSION_RETIRED', `v6 «Solo por email» sin teléfono → 400 WAITLIST_POLICY_VERSION_RETIRED (${res.status} ${res.code})`);
  const expectedRows = before + 2;
  assert((await prisma.waitlistEntry.count()) === expectedRows, 'la v6 retirada no crea filas');

  // Bloque E (otra IP, 2 envíos): la v5 retirada, con o sin teléfono.
  const ipE = nextIp();
  const te = [await formToken(ipE), await formToken(ipE)];
  await sleep((te[0].minSeconds + 0.5) * 1000);
  const v5 = (token, extra = {}) => payload(token, { email: `ci.v5.${run}@example.com`, privacyPolicyVersion: 'lista-espera-v5', ...extra });
  const { phone: _noPhone, ...v5NoPhone } = v5(te[0].token);
  res = await postCode(v5NoPhone, ipE);
  assert(res.status === 400 && res.code === 'WAITLIST_POLICY_VERSION_RETIRED', `v5 sin teléfono → 400 WAITLIST_POLICY_VERSION_RETIRED (${res.status} ${res.code})`);
  res = await postCode(v5(te[1].token), ipE);
  assert(res.status === 400 && res.code === 'WAITLIST_POLICY_VERSION_RETIRED', `v5 con teléfono → 400 WAITLIST_POLICY_VERSION_RETIRED (${res.status} ${res.code})`);
  assert((await prisma.waitlistEntry.count()) === expectedRows, 'la v5 retirada no crea filas');
}

main()
  .then(() => console.log('Lista de espera verificada contra PostgreSQL real.'))
  .catch((error) => {
    console.error(`verify-waitlist falló: ${error instanceof Error ? error.message : 'error desconocido'}`);
    process.exitCode = 1;
  })
  .finally(async () => {
    if (previousIds) await prisma.waitlistEntry.deleteMany({ where: { id: { notIn: [...previousIds] } } });
    await prisma.$disconnect();
  });
