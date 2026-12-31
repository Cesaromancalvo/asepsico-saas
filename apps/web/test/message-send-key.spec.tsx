import { afterEach, beforeEach, expect, it, jest } from '@jest/globals';
import type { ReactNode } from 'react';

/* Mensajes del equipo y del portal: cada envío lleva su clave, y repetir el que no se pudo confirmar lleva la misma. Datos ficticios. */

jest.mock('next/link', () => ({ __esModule: true, default: ({ children }: { children: ReactNode }) => children }));
jest.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams(), useRouter: () => ({ replace: () => undefined }) }));
jest.mock('../components/Sidebar', () => ({ __esModule: true, default: () => null }));
jest.mock('../components/PortalBooking', () => ({ __esModule: true, default: () => null }));
const mockViewer = { userId: 't1', role: 'OWNER', isClinician: true };
jest.mock('../lib/clinical', () => ({ ...(jest.requireActual('../lib/clinical') as object), useViewer: () => mockViewer }));

import MessagesPage from '../app/messages/page';
import PortalPage from '../app/portal/page';
import { resetSessionOwnerForTests } from '../lib/session-owner';
import { mount } from './mini-render';

const g = globalThis as any;
const saved = { window: g.window, document: g.document, fetch: g.fetch, FormData: g.FormData };
let sent: { key: string | null; body: any }[];
let answer: () => Response;
let typed: string;
/** Lecturas del hilo, y qué pasa con ellas. */
let reads: number;
let readThread: (() => Response | Promise<Response>) | null;
/** De quién es ahora la sesión del portal, o `null` si no se puede comprobar. */
let owner: string | null;
const task = { id: 't1', title: 'Registro ficticio', status: 'PENDING', patientFeedback: '' };
let thread: any[];
const row = { id: 'c1', status: 'OPEN', patientCanReply: true, updatedAt: '2027-01-05T09:00:00.000Z', canReadMessages: true, unreadCount: 0, messages: [], patient: { id: 'p1', firstName: 'Ana', lastName: 'Ficticia' } };
const saved201 = () => new Response('{}', { status: 201 });

beforeEach(() => {
  resetSessionOwnerForTests();
  reads = 0; readThread = null; owner = 'p1'; sent = []; thread = []; answer = saved201; typed = '';
  g.window = { location: { pathname: '/', search: '', reload: () => undefined }, history: { replaceState: () => undefined }, addEventListener: () => undefined, removeEventListener: () => undefined, dispatchEvent: () => true };
  g.document = { documentElement: { style: {} }, cookie: 'csrf_token=x; portal_csrf_token=y', getElementById: () => ({ value: 'Respuesta ficticia' }) };
  g.FormData = class { get() { return typed; } };
  g.fetch = async (url: string, init: RequestInit = {}) => {
    const path = url.replace(/^.*\/v1/, '');
    if (init.method === 'PATCH') return saved201();
    if (init.method === 'POST') { sent.push({ key: new Headers(init.headers).get('idempotency-key'), body: JSON.parse(String(init.body)) }); return answer(); }
    if (path === '/portal/dashboard' && owner === null) throw new TypeError('Failed to fetch');
    if (path === '/portal/dashboard') return new Response(JSON.stringify({ patient: { id: owner, firstName: 'Ana', lastName: 'Ficticia' }, accessorType: 'PATIENT', sessions: [], tasks: [task], consents: [], invoices: [], resources: [], mustChangePassword: false }));
    if (path === '/messages') return new Response(JSON.stringify([row]));
    if (/messages/.test(path)) { reads += 1; if (readThread) return readThread(); }
    return new Response(JSON.stringify(/messages/.test(path) ? { ...row, messages: thread } : []));
  };
});
afterEach(() => { Object.assign(g, saved); });

async function open(area: string, page: any) {
  const view = mount(page);
  const settle = async () => { for (let i = 0; i < 3; i += 1) await view.settle(); };
  const press = async (starts: string) => { view.find('button', (_p, text) => text.startsWith(starts)).props.onClick(); await settle(); };
  await settle();
  if (area === 'equipo') await press('Ana Ficticia');
  return {
    send: async (text: string) => {
      typed = text;
      if (area === 'equipo') { view.find('textarea').props.onChange({ target: { value: text } }); await settle(); }
      void view.find('form').props.onSubmit({ preventDefault: () => undefined, currentTarget: { reset: () => undefined } });
      await settle();
    },
    /** Algo distinto de enviar vuelve a pedir el hilo. */
    reload: () => press(area === 'equipo' ? 'Bloquear respuestas' : 'Guardar progreso'),
  };
}
const PAGES: [string, any][] = [['equipo', <MessagesPage key="m" />], ['portal', <PortalPage key="p" />]];
/** Solo el equipo sabe quién escribió cada mensaje del hilo (`senderUserId`). */
const TEAM = PAGES.slice(0, 1);
/** Mensaje de quien escribe en cada pantalla, o de la otra parte. */
const message = (area: string, id: string, body: string, mine = true) => ({ id, body, createdAt: '2027-01-05T09:00:00.000Z', ...(mine === (area === 'equipo') ? { senderType: 'PROFESSIONAL', senderUserId: 't1' } : { senderType: 'PATIENT', senderUserId: null }) });
const lost = () => { throw new TypeError('Failed to fetch'); };

it.each(PAGES)('%s: misma clave al repetir lo no confirmado; otra si cambia el texto o ya se envió', async (area, page) => {
  const { send } = await open(area, page);
  answer = lost;
  await send('Hola'); await send('Hola'); await send('Hola otra vez');
  answer = saved201;
  await send('Hola otra vez'); await send('Hola otra vez');
  const keys = sent.map((s) => s.key);
  expect(sent.map((s) => s.body.body)).toEqual(['Hola', 'Hola', 'Hola otra vez', 'Hola otra vez', 'Hola otra vez']);
  for (const key of keys) expect(key).toMatch(/^[0-9a-f]{32}$/);
  expect([keys[1] === keys[0], keys[2] === keys[1], keys[3] === keys[2], keys[4] === keys[3]]).toEqual([true, false, true, false]);
  expect(sent.every((s) => !('idempotencyKey' in s.body))).toBe(true);
});

it.each(TEAM)('%s: si el envío sin confirmar ya se ve en el hilo, escribir lo mismo es otro mensaje', async (area, page) => {
  const { send, reload } = await open(area, page);
  answer = lost;
  await send('Sí');
  answer = saved201;
  thread = [message(area, 'm1', 'Sí'), message(area, 'm2', '¿Y a las seis?', false)];
  await reload();
  await send('Sí');
  expect(sent).toHaveLength(2);
  expect(sent[1].key).not.toBe(sent[0].key);
});

it.each(PAGES)('%s: si no ha llegado, la clave se conserva: no cuentan uno igual de antes, uno de la otra parte ni otro texto', async (area, page) => {
  thread = [message(area, 'm0', 'Sí')];
  const { send, reload } = await open(area, page);
  answer = lost;
  await send('Sí');
  thread = [...thread, message(area, 'm1', 'Sí', false), message(area, 'm2', 'Sí, gracias')];
  answer = saved201;
  await reload();
  await send('Sí');
  expect(sent).toHaveLength(2);
  expect(sent[1].key).toBe(sent[0].key);
});

it('equipo: el mismo texto de otra persona del equipo no cuenta como propio', async () => {
  const { send, reload } = await open('equipo', <MessagesPage />);
  answer = lost;
  await send('Sí');
  thread = [{ ...message('equipo', 'm1', 'Sí'), senderUserId: 't2' }];
  answer = saved201;
  await reload();
  await send('Sí');
  expect(sent[1].key).toBe(sent[0].key);
});

/** Abre la pantalla con una caja de verdad: en el portal el texto vive en el <textarea>. */
async function openBox(area: string, page: any) {
  const box = { value: '' };
  const view = mount(page, area === 'portal' ? (type) => (type === 'textarea' ? box : undefined) : undefined);
  const settle = async () => { for (let i = 0; i < 3; i += 1) await view.settle(); };
  await settle();
  if (area === 'equipo') { view.find('button', (_p, text) => text.startsWith('Ana Ficticia')).props.onClick(); await settle(); }
  const write = async (text: string) => { typed = box.value = text; if (area === 'equipo') { view.find('textarea').props.onChange({ target: { value: text } }); await settle(); } };
  return {
    view, write, settle,
    inBox: () => (area === 'equipo' ? view.find('textarea').props.value : box.value),
    submit: () => { void view.find('form').props.onSubmit({ preventDefault: () => undefined, currentTarget: { reset: () => { box.value = ''; } } }); },
    reload: async () => { view.find('button', (_p, text) => text.startsWith(area === 'equipo' ? 'Bloquear respuestas' : 'Guardar progreso')).props.onClick(); await settle(); },
  };
}

it.each(TEAM)('%s: sin respuesta pero ya en el hilo: «Tu mensaje sí se envió» y la caja queda vacía', async (area, page) => {
  const { view, write, submit, settle, inBox } = await openBox(area, page);
  await write(' Sí ');
  answer = () => { thread = [message(area, 'm1', 'Sí')]; return lost(); };
  submit(); await settle();
  expect(view.text()).toContain('Tu mensaje sí se envió.');
  expect(view.text()).not.toMatch(/No hemos podido confirmar|Failed to fetch/);
  expect(inBox()).toBe('');
});

it.each(TEAM)('%s: si no está en el hilo, conserva el texto y dice que repetirlo no lo duplica; el aviso llega cuando aparece', async (area, page) => {
  const { view, write, submit, settle, inBox, reload } = await openBox(area, page);
  await write('Sí');
  answer = lost;
  submit(); await settle();
  expect(view.text()).toContain('No hemos podido confirmar el envío. Vuelve a enviarlo sin cambiar el texto: si ya llegó, no se duplicará.');
  expect(inBox()).toBe('Sí');
  answer = saved201; thread = [message(area, 'm1', 'Sí')];
  await reload();
  expect(view.text()).toContain('Tu mensaje sí se envió.');
  expect(inBox()).toBe('');
});

it.each(PAGES)('%s: un texto cambiado después no se borra, ni aunque solo cambie un espacio', async (area, page) => {
  const notice = area === 'equipo' ? 'Tu mensaje anterior sí se envió. Lo que hay ahora en la caja está sin enviar.' : 'En la conversación ya aparece un mensaje igual al que intentaste enviar. Lo que hay ahora en la caja está sin enviar.';
  for (const changed of ['Sí, y otra cosa', 'Sí ']) {
    thread = [];
    const { view, write, submit, settle, inBox, reload } = await openBox(area, page);
    await write('Sí');
    answer = lost;
    submit(); await settle();
    await write(changed);
    answer = saved201; thread = [message(area, 'm1', 'Sí')];
    await reload();
    expect(inBox()).toBe(changed);
    expect(view.text()).toContain(notice);
  }
});

it.each(PAGES)('%s: un envío normal, o rechazado, no saca el aviso', async (area, page) => {
  const { view, write, submit, settle, inBox } = await openBox(area, page);
  await write('Hola');
  answer = () => new Response('{"message":"La conversación está cerrada"}', { status: 400 });
  submit(); await settle();
  expect(view.text()).toContain('La conversación está cerrada');
  expect(inBox()).toBe('Hola');
  answer = () => { thread = [message(area, 'm1', 'Hola')]; return saved201(); };
  submit(); await settle();
  expect(view.text()).not.toMatch(/sí se envió|cerrada$/);
  expect(inBox()).toBe('');
});

it('portal: el límite de peticiones se dice en español junto al botón y conserva el texto', async () => {
  const { view, write, submit, settle, inBox } = await openBox('portal', <PortalPage />);
  await write('Hola');
  answer = () => new Response('{"message":"ThrottlerException: Too Many Requests"}', { status: 429 });
  submit(); await settle();
  expect(view.text()).toContain('Demasiadas peticiones seguidas. Espera un minuto y vuelve a intentarlo.');
  expect(view.text()).not.toContain('Throttler');
  expect(inBox()).toBe('Hola');
});

const SAME = 'En la conversación ya aparece un mensaje igual. Si es el tuyo, no hace falta repetirlo.';
/** Como la API: una clave es un mensaje; repetirla devuelve el que ya había. */
function keep(onlyIfNew: () => void = () => undefined) {
  const { key, body } = sent.at(-1)!;
  const id = `de-${key}`;
  if (!thread.some((m) => m.id === id)) { thread = [...thread, message('portal', id, body.body)]; onlyIfNew(); }
  return new Response(JSON.stringify({ id }), { status: 201 });
}

it('portal: un mensaje igual de la otra cuenta (paciente o tutor) no se da por propio; al reenviar, el que faltaba se guarda', async () => {
  const { view, write, submit, settle, inBox, reload } = await openBox('portal', <PortalPage />);
  await write('Sí');
  answer = () => { thread = [message('portal', 'del-tutor', 'Sí')]; return lost(); }; // el del paciente no ha llegado
  submit(); await settle();
  expect(view.text()).toContain(SAME);
  expect(view.text()).not.toContain('sí se envió');
  expect(inBox()).toBe('Sí');
  await reload(); // lo mismo si el hilo llega por otro camino
  expect(inBox()).toBe('Sí');
  answer = () => keep();
  submit(); await settle();
  expect(sent[1].key).toBe(sent[0].key);
  expect(thread.map((m) => m.id)).toEqual(['del-tutor', `de-${sent[0].key}`]);
  expect(view.text()).toContain('Mensaje enviado.');
  expect(inBox()).toBe('');
});

it('portal: si el que se ve sí era el suyo, repetirlo no lo duplica, lo dice, y otro envío igual es otro mensaje', async () => {
  const { view, write, submit, settle, inBox } = await openBox('portal', <PortalPage />);
  await write('Sí');
  answer = () => { keep(); return lost(); };
  submit(); await settle();
  expect(view.text()).toContain(SAME);
  answer = () => keep();
  submit(); await settle();
  expect(thread).toHaveLength(1);
  expect(view.text()).toContain('Este mensaje ya estaba enviado y no se ha repetido. Si quieres enviarlo otra vez, pulsa «Enviar mensaje» de nuevo.');
  expect(view.text()).not.toContain('Mensaje enviado.');
  expect(inBox()).toBe('Sí');
  submit(); await settle();
  expect(thread).toHaveLength(2);
  expect(view.text()).toContain('Mensaje enviado.');
  expect(inBox()).toBe('');
});

it('portal: si al repetirlo no se sabe qué mensaje ha devuelto la API, no se afirma que se envió', async () => {
  const { view, write, submit, settle, inBox } = await openBox('portal', <PortalPage />);
  await write('Sí');
  answer = () => { keep(); return lost(); };
  submit(); await settle();
  answer = () => new Response('{"id":', { status: 201 }); // cuerpo cortado
  submit(); await settle();
  expect(view.text()).not.toContain('Mensaje enviado.');
  expect(inBox()).toBe('Sí');
});

it.each([['es de otra persona', 'p2'], ['no se puede comprobar', null]])('portal: tras un envío sin confirmar, si la sesión %s no se pide la conversación', async (_name, next) => {
  const { view, write, submit, settle, inBox } = await openBox('portal', <PortalPage />);
  await write('Hola');
  const before = reads;
  // La sesión cambia mientras se envía: la comprobación de antes de enviar todavía era buena.
  answer = () => { owner = next; g.document.cookie = 'portal_csrf_token=otra'; return lost(); };
  submit(); await settle();
  expect(sent).toHaveLength(1);
  expect(reads).toBe(before);
  expect(inBox()).toBe('Hola');
  if (next === null) expect(view.text()).toContain('La conversación puede no estar actualizada.');
});

it.each(PAGES)('%s: si no se puede mirar el hilo, dice que puede no estar actualizado', async (area, page) => {
  const { view, write, submit, settle, inBox } = await openBox(area, page);
  await write('Hola');
  answer = lost; readThread = lost;
  submit(); await settle();
  expect(view.text()).toContain('si ya llegó, no se duplicará. La conversación puede no estar actualizada.');
  expect(inBox()).toBe('Hola');
  readThread = null;
  submit(); await settle();
  expect(view.text()).toContain('si ya llegó, no se duplicará.');
  expect(view.text()).not.toContain('puede no estar actualizada');
});

it.each(PAGES)('%s: si el hilo llega con otro intento en curso, la clave no se olvida', async (area, page) => {
  const { view, write, submit, settle, inBox } = await openBox(area, page);
  await write('Sí');
  let arrive!: (response: Response) => void;
  answer = lost; readThread = () => new Promise((resolve) => { arrive = resolve; });
  submit(); await settle(); // sin confirmar, y mirando si llegó
  let fail!: () => void;
  answer = () => new Promise((_resolve, reject) => { fail = () => reject(new TypeError('Failed to fetch')); }) as unknown as Response;
  submit(); await settle(); // segundo intento en curso
  thread = [message(area, 'm1', 'Sí')];
  readThread = null;
  arrive(new Response(JSON.stringify({ ...row, messages: thread }))); await settle();
  expect(inBox()).toBe('Sí');
  expect(view.text()).not.toMatch(/sí se envió|ya aparece un mensaje igual/);
  submit(); await settle(); // otra pulsación mientras tanto no manda nada
  expect(sent).toHaveLength(2);
  fail(); await settle();
  expect(view.text()).toContain(area === 'equipo' ? 'Tu mensaje sí se envió.' : SAME);
  expect(sent[1].key).toBe(sent[0].key);
});

it('portal: lo escrito mientras se envía no se borra al confirmarse', async () => {
  const { write, submit, settle, inBox } = await openBox('portal', <PortalPage />);
  await write('Hola');
  let confirm!: (response: Response) => void;
  answer = () => new Promise((resolve) => { confirm = resolve; }) as unknown as Response;
  submit(); await settle();
  await write('Hola, y otra cosa');
  confirm(new Response('{"id":"m1"}', { status: 201 })); await settle();
  expect(inBox()).toBe('Hola, y otra cosa');
});
