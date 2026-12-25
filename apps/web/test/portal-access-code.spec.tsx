import { afterEach, beforeEach, expect, it, jest } from '@jest/globals';
import type { ReactNode } from 'react';
import type { PortalAccountContract } from '@asepsico/contracts';

/* Acceso al portal sin contraseña temporal: la ficha, la ventana del código y las altas. */

jest.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams('id=c111111111111111111111111'), usePathname: () => '/patients', useRouter: () => ({ push: () => undefined, replace: () => undefined }) }));
jest.mock('next/link', () => ({ __esModule: true, default: 'a' }));
jest.mock('../components/Sidebar', () => ({ __esModule: true, default: () => null }));
jest.mock('../components/QrCode', () => ({ __esModule: true, default: 'qr' }));

import SignupsPage from '../app/portal-signups/page';
import PortalAccessPage from '../app/patients/view/portal/page';
import ActivationDialog from '../components/ActivationDialog';
import LinkPatientDialog from '../components/LinkPatientDialog';
import { mount } from './mini-render';

const g = globalThis as any;
const saved = { window: g.window, document: g.document, fetch: g.fetch, BroadcastChannel: g.BroadcastChannel, requestAnimationFrame: g.requestAnimationFrame };
const ID = 'c1111111111111111111111111'.slice(0, 25);
const TOKEN = 'c'.repeat(43);
const NEXT = 'd'.repeat(43);
const soon = () => new Date(Date.now() + 3600_000).toISOString();
const code = (token = TOKEN) => ({ token, expiresAt: soon(), delivery: 'IN_PERSON_ONLY' as const });
const account = (patch: Partial<PortalAccountContract> = {}) => ({
  id: 'a1', email: 'ana@example.test', accessorType: 'PATIENT', guardianName: null, guardianRelationship: null, status: 'PENDING', used: false,
  canIssueCode: true, codeBlockedReason: null, canChangeEmail: true, codeExpiresAt: null, lastLoginAt: null, createdAt: '2026-12-01T09:00:00.000Z', ...patch,
}) as PortalAccountContract;

let accounts: PortalAccountContract[];
let mode: string;
let calls: { method: string; path: string; body: any }[];
let answers: Record<string, () => Response>;
let replaced: string[];
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

beforeEach(() => {
  accounts = [account()]; mode = 'PATIENT_ONLY'; calls = []; answers = {}; replaced = [];
  g.requestAnimationFrame = () => 0;
  g.window = {
    location: { origin: 'https://app.example.test', pathname: '/patients', search: '', href: '', replace: (url: string) => replaced.push(url) },
    addEventListener: () => undefined, removeEventListener: () => undefined, dispatchEvent: () => true,
  };
  g.document = { cookie: 'csrf_token=x', activeElement: null, contains: () => false, getElementById: () => null, documentElement: { style: {}, classList: { add: () => undefined, remove: () => undefined } }, addEventListener: () => undefined, removeEventListener: () => undefined };
  g.BroadcastChannel = class { postMessage() { /* nada */ } close() { /* nada */ } };
  g.fetch = async (url: string, init: RequestInit = {}) => {
    const path = url.replace(/^.*\/api\/v1/, '');
    const method = init.method ?? 'GET';
    calls.push({ method, path, body: init.body ? JSON.parse(String(init.body)) : undefined });
    const answer = answers[`${method} ${path}`];
    if (answer) return answer();
    if (path === '/patients/c111111111111111111111111') return json({ portalAccessMode: mode });
    if (path === '/patients/c111111111111111111111111/portal-accounts') return json(accounts);
    if (path === '/scheduling/professionals') return json({ timeZone: 'Europe/Madrid', professionals: [] });
    return json([]);
  };
});
/** Al terminar se desmonta: la caducidad del código deja un temporizador de una hora. */
let mounted: ReturnType<typeof mount>[] = [];
afterEach(() => { mounted.forEach((view) => view.update(<></>)); mounted = []; Object.assign(g, saved); });

/** <dialog> de mentira: se abre y se cierra. */
const dialogStub = (type: string) => (type === 'dialog' ? { open: false, showModal() { this.open = true; }, close() { this.open = false; } } : { focus: () => undefined });
const open = async (screen: ReactNode) => { const view = mount(screen as any, dialogStub); mounted.push(view); await view.settle(); return view; };
type View = Awaited<ReturnType<typeof open>>;
const has = (view: View, label: string) => { try { view.find('button', (_p, text) => text === label); return true; } catch { return false; } };
const press = async (view: View, label: string) => { view.find('button', (_p, text) => text === label).props.onClick({}); await view.settle(); };
const ISSUE = 'POST /patients/c111111111111111111111111/portal-accounts/a1/activation-code';
const issued = () => json({ portalAccountId: 'a1', purpose: 'ACTIVATE', activation: code() });

it('ninguna pantalla del equipo pide una contraseña para el paciente', async () => {
  mode = 'SHARED'; accounts = [];
  const view = await open(<PortalAccessPage />);
  expect(() => view.find('input', (p) => p.type === 'password')).toThrow();
  view.change('input', (p) => p['aria-describedby'] === 'portal-patient-email-hint', ' ana@example.test ');
  await view.submit();
  expect(calls.find((c) => c.method === 'POST')).toEqual({ method: 'POST', path: '/patients/c111111111111111111111111/portal-account', body: { email: 'ana@example.test', accessorType: 'PATIENT' } });
});

it('antes de dar el código se comprueba el correo, y se manda el que se ha visto', async () => {
  answers[ISSUE] = issued;
  const view = await open(<PortalAccessPage />);
  await press(view, 'Mostrar código');
  expect(calls.some((c) => c.method === 'POST')).toBe(false);
  expect(view.text()).toContain('Léele el correo en voz alta');
  expect(view.text()).toContain('Avisaremos en la aplicación a los demás profesionales');
  await press(view, 'Es correcto, mostrar código');
  expect(calls.find((c) => c.method === 'POST')).toEqual({ method: 'POST', path: '/patients/c111111111111111111111111/portal-accounts/a1/activation-code', body: { email: 'ana@example.test' } });
  expect(view.find('qr').props.value).toBe(`https://app.example.test/portal/activar/#t=${TOKEN}`);
  expect(calls.map((c) => c.path).join()).not.toContain(TOKEN);
});

it('si el correo cambió mientras tanto, no hay código: enseña el nuevo y pide comprobarlo otra vez', async () => {
  answers[ISSUE] = () => { accounts = [account({ email: 'otra@example.test' })]; return json({ code: 'PORTAL_ACCOUNT_CHANGED', message: 'x' }, 409); };
  const view = await open(<PortalAccessPage />);
  await press(view, 'Mostrar código');
  await press(view, 'Es correcto, mostrar código');
  expect(() => view.find('qr')).toThrow();
  expect(view.text()).toContain('Comprueba otra vez el correo');
  expect(view.find('p', (p) => String(p.className).startsWith('pa-email')).children).toEqual(['otra@example.test']);
  answers[ISSUE] = issued;
  await press(view, 'Es correcto, mostrar código');
  expect(calls.filter((c) => c.path.endsWith('/activation-code')).map((c) => c.body.email)).toEqual(['ana@example.test', 'otra@example.test']);
});

it('quien no trata no ve el código ni el cambio de correo de una cuenta ya usada', async () => {
  accounts = [account({ used: true, canIssueCode: false, codeBlockedReason: 'NOT_TREATING', canChangeEmail: false })];
  const view = await open(<PortalAccessPage />);
  expect(view.text()).toContain('se lo da el profesional que le atiende');
  expect(has(view, 'Mostrar código') || has(view, 'Cambiar correo')).toBe(false);
  expect(view.find('select').props.disabled).toBe(true);
});

it.each<[string, string]>([
  ['GUARDIAN_NOT_AVAILABLE', 'todavía no se pueden activar'], ['ACCESS_MODE', 'no incluye esta cuenta'], ['PATIENT_CLOSED', 'archivado'], ['OTHER_ACCOUNT', 'ya usa otra cuenta'],
])('explica por qué no hay código: %s', async (codeBlockedReason, text) => {
  accounts = [account({ canIssueCode: false, codeBlockedReason: codeBlockedReason as PortalAccountContract['codeBlockedReason'] })];
  expect((await open(<PortalAccessPage />)).text()).toContain(text);
});

it('una dirección liberada no se enseña como correo y se puede poner otra', async () => {
  accounts = [account({ email: 'x1@liberado.invalid', status: 'DISABLED', used: true, canIssueCode: false, codeBlockedReason: 'EMAIL_RELEASED' })];
  const view = await open(<PortalAccessPage />);
  expect(view.text()).toContain('Sin correo');
  expect(view.text()).not.toContain('.invalid');
  expect(has(view, 'Poner correo')).toBe(true);
  expect(has(view, 'Volver a preparar')).toBe(false);
});

it('cambiar el correo de una cuenta en uso avisa de que la cierra', async () => {
  accounts = [account({ status: 'ACTIVE', used: true })];
  answers['PATCH /patients/c111111111111111111111111/portal-accounts/a1/email'] = () => json(account({ email: 'nueva@example.test', used: true }));
  const view = await open(<PortalAccessPage />);
  await press(view, 'Cambiar correo');
  expect(view.text()).toContain('Se cerrará su acceso ahora mismo');
  view.change('input', (p) => p.type === 'email', 'nueva@example.test');
  await view.submit();
  expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({ email: 'nueva@example.test' });
  expect(view.text()).toContain('necesita un código para entrar');
});

const dialogCode = (activation = code()) => ({ patientId: 'c111111111111111111111111', portalAccountId: 'a1', email: 'ana@example.test', activation });

it('«Mostrar otro código» cambia el QR; si la cuenta cambió, lo quita', async () => {
  answers[ISSUE] = () => json({ portalAccountId: 'a1', purpose: 'ACTIVATE', activation: code(NEXT) });
  const view = await open(<ActivationDialog code={dialogCode()} onClose={() => undefined} />);
  await press(view, 'Mostrar otro código');
  expect(view.find('qr').props.value).toContain(NEXT);
  answers[ISSUE] = () => json({ code: 'PORTAL_ACCOUNT_CHANGED' }, 409);
  await press(view, 'Mostrar otro código');
  expect(() => view.find('qr')).toThrow();
  expect(has(view, 'Abrir en este equipo') || has(view, 'Mostrar otro código')).toBe(false);
});

it('un código caducado no se enseña', async () => {
  const view = await open(<ActivationDialog code={dialogCode({ ...code(), expiresAt: new Date(Date.now() - 1000).toISOString() })} onClose={() => undefined} />);
  expect(() => view.find('qr')).toThrow();
  expect(view.text()).toContain('ha caducado');
  expect(has(view, 'Abrir en este equipo')).toBe(false);
});

it('«Abrir en este equipo» cierra antes la sesión, y si no se confirma no abre nada', async () => {
  answers['POST /auth/logout'] = () => json({}, 503);
  const view = await open(<ActivationDialog code={dialogCode()} onClose={() => undefined} />);
  await press(view, 'Abrir en este equipo');
  expect(view.text()).toContain('se cerrará tu sesión');
  expect(calls).toEqual([]);
  await press(view, 'Cerrar mi sesión y abrir');
  expect(replaced).toEqual([]);
  answers['POST /auth/logout'] = () => json({ ok: true });
  await press(view, 'Reintentar');
  expect(replaced).toEqual([`https://app.example.test/portal/activar/#t=${TOKEN}&equipo=consulta`]);
});

it('«Abrir en este equipo» cierra también el portal que otro dejó abierto; si no se confirma, no abre ni cierra lo tuyo', async () => {
  answers['POST /portal/auth/logout'] = () => json({}, 503);
  answers['GET /portal/dashboard'] = () => json({ patient: { id: 'otro' } });
  const view = await open(<ActivationDialog code={dialogCode()} onClose={() => undefined} />);
  await press(view, 'Abrir en este equipo');
  await press(view, 'Cerrar mi sesión y abrir');
  expect(view.text()).toContain('No se ha podido cerrar la sesión');
  expect(replaced).toEqual([]);
  expect(calls.map((c) => c.path)).toEqual(['/portal/auth/logout', '/portal/dashboard']);
  answers['GET /portal/dashboard'] = () => json({}, 401); // ya no queda sesión del portal
  await press(view, 'Reintentar');
  expect(calls.map((c) => c.path).slice(2)).toEqual(['/portal/auth/logout', '/portal/dashboard', '/auth/logout']);
  expect(replaced).toHaveLength(1);
});

const request = { id: 'r1', firstName: 'Ana', lastName: 'Ejemplo', email: 'ana@example.test', phone: null, birthDate: '1990-05-04', createdAt: '2026-12-20T09:00:00.000Z', expiresAt: '2027-01-03T09:00:00.000Z', professionalId: 'p1' };

it.each<[string, boolean, string]>([['sin código', false, 'queda pendiente'], ['con código', true, 'Entrará con']])('al aceptar un alta %s', async (_name, given, text) => {
  const list = () => json([request]);
  g.fetch = ((real) => async (url: string, init: RequestInit = {}) => (url.includes('/portal-signup-requests') && (init.method ?? 'GET') === 'GET' ? list() : real(url, init)))(g.fetch);
  answers['POST /portal-signup-requests/r1/create-patient'] = () => json({ patientId: 'c111111111111111111111111', portalAccountId: 'a1', activation: given ? code() : null });
  const view = await open(<SignupsPage />);
  await press(view, 'Crear paciente nuevo');
  await press(view, 'Sí, crear paciente');
  expect(view.text()).toContain(text);
});

it('si el paciente ya tiene cuenta, vincular lleva a esa cuenta', async () => {
  const patient = { id: 'c1111111111111111111111111'.slice(0, 25), firstName: 'Ana', lastName: 'Ejemplo', birthDate: '1990-05-04' };
  answers['GET /patients?q=Ejemplo&pageSize=10'] = () => json({ data: [patient] });
  answers['POST /portal-signup-requests/r1/link'] = () => json({ code: 'PORTAL_ACCOUNT_ALREADY_EXISTS', message: 'x' }, 409);
  const view = await open(<LinkPatientDialog request={request as any} onClose={() => undefined} onLinked={() => { throw new Error('no se ha vinculado'); }} />);
  view.find('input', (p) => p.type === 'radio').props.onChange();
  await view.settle();
  await press(view, 'Vincular');
  expect(view.text()).toContain('ya tiene cuenta en el portal');
  expect(view.find('a').props.href).toBe(`/patients/view/portal/?id=${patient.id}`);
});

it('sin la verificación en dos pasos activada lo dice, en vez de «no puedes verlo»', async () => {
  answers[`GET /patients/${ID}/portal-accounts`] = () => json({ code: 'MFA_SETUP_REQUIRED', message: 'x' }, 403);
  const view = await open(<PortalAccessPage />);
  expect(view.text()).toContain('Activa la verificación en dos pasos');
  answers = { [`GET /patients/${ID}/portal-accounts`]: () => json({}, 403) };
  expect((await open(<PortalAccessPage />)).text()).toContain('No puedes ver este acceso');
});

it('antes de desactivar avisa de que después el correo solo lo cambia quien trata', async () => {
  const view = await open(<PortalAccessPage />);
  await press(view, 'Desactivar todo el acceso');
  expect(view.text()).toContain('el correo solo podrá cambiarlo el profesional que le atiende');
  expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
});
