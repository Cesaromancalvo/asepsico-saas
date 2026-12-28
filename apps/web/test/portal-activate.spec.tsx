import { afterEach, beforeEach, expect, it, jest } from '@jest/globals';

/* /portal/activar: correo a la vista, textos si tocan y contraseña. El código, solo en el cuerpo. */

jest.mock('next/link', () => ({ __esModule: true, default: 'a' }));

import ActivatePage from '../app/portal/activar/page';
import { PORTAL_SIGNUP_NOTICE_VERSIONS, PREPARED_NOTICE_VERSION } from '../lib/portal-signup';
import { mount } from './mini-render';

const g = globalThis as any;
const saved = { window: g.window, fetch: g.fetch, FormData: g.FormData };
const TOKEN = 't'.repeat(43);
const PASSWORD = 'Ficticia-1234567';
const portalTermsVersion = PORTAL_SIGNUP_NOTICE_VERSIONS.portalTerms;
const NOTICES = { privacyNoticeVersion: PREPARED_NOTICE_VERSION, portalTermsVersion };
let info: any;
let activate: () => Promise<Response>;
let calls: { url: string; body: any }[];
let typed: Record<string, string>;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

beforeEach(() => {
  info = { email: 'ana@example.test', accessorType: 'PATIENT', isReset: false, notices: null };
  activate = async () => json({ ok: true });
  calls = []; typed = { password: PASSWORD, repeat: PASSWORD };
  g.FormData = class { get(name: string) { return typed[name] ?? null; } };
  g.fetch = async (url: string, init: RequestInit) => {
    calls.push({ url, body: JSON.parse(String(init.body)) });
    return url.endsWith('/activation-info') ? (info instanceof Response ? info : json(info)) : activate();
  };
});
afterEach(() => { Object.assign(g, saved); });

let onHash: () => void;
async function open(extra = '') {
  const location = { pathname: '/portal/activar/', search: '', hash: `#t=${TOKEN}${extra}` };
  g.window = { location, history: { replaceState: (_d: unknown, _t: string, url: string) => { location.hash = url.split('#')[1] ?? ''; } }, addEventListener: (type: string, fn: () => void) => { if (type === 'hashchange') onHash = fn; }, removeEventListener: () => undefined };
  const view = mount(<ActivatePage />);
  await view.settle();
  expect(location.hash).toBe('');
  return view;
}
type View = Awaited<ReturnType<typeof open>>;
const press = async (view: View, label: string) => { view.find('button', (_p, text) => text === label).props.onClick({}); await view.settle(); };
const send = async (view: View) => { void view.find('form').props.onSubmit({ preventDefault: () => undefined, currentTarget: { reset: () => undefined } }); await view.settle(); };
const tick = async (view: View, index: number) => { let n = 0; view.find('input', (p) => p.type === 'checkbox' && n++ === index).props.onChange({ target: { checked: true } }); await view.settle(); };
const heading = (view: View) => view.find('h1').children.map((c) => (typeof c === 'string' ? c : '')).join('');

it('enseña el correo antes de nada y, si no es el suyo, no sigue', async () => {
  const view = await open();
  expect(view.text()).toContain('ana@example.test');
  expect(() => view.find('input')).toThrow();
  await press(view, 'No es mi correo');
  expect(heading(view)).toBe('No sigas con este código');
  expect(calls).toEqual([{ url: expect.stringMatching(/\/activation-info$/), body: { token: TOKEN } }]);
});

it('con los textos ya leídos pasa a la contraseña y termina ofreciendo entrar', async () => {
  const view = await open();
  await press(view, 'Sí, es mi correo');
  await send(view);
  expect(calls[1]).toEqual({ url: expect.stringMatching(/\/activate$/), body: { token: TOKEN, password: PASSWORD } });
  expect(heading(view)).toBe('Cuenta lista');
  expect(view.find('a').props.href).toBe('/portal/login');
});

it.each([
  ['cuenta preparada', PREPARED_NOTICE_VERSION, '/portal/activar/informacion'],
  ['alta por QR', PORTAL_SIGNUP_NOTICE_VERSIONS.privacyNotice, '/portal/alta/informacion'],
])('textos sin aceptar (%s): dos casillas sin marcar y las versiones que se han visto', async (_name, privacyNoticeVersion, href) => {
  info.notices = { privacyNoticeVersion, portalTermsVersion };
  const view = await open();
  await press(view, 'Sí, es mi correo');
  expect(view.find('a').props.href).toBe(href);
  const next = () => view.find('button', (_p, text) => text === 'Continuar').props.disabled;
  await tick(view, 0);
  expect(next()).toBe(true);
  await send(view);
  expect(() => view.find('input', (p) => p.type === 'password')).toThrow();
  await tick(view, 1);
  expect(next()).toBe(false);
  await send(view);
  await send(view);
  expect(calls[1].body).toEqual({ token: TOKEN, password: PASSWORD, privacyNoticeAcknowledged: true, portalTermsAccepted: true, privacyNoticeVersion, portalTermsVersion });
});

it('no deja aceptar una versión que esta web no enseña, ni a un tutor los textos del paciente', async () => {
  for (const patch of [{ notices: { ...NOTICES, privacyNoticeVersion: 'otra' } }, { notices: NOTICES, accessorType: 'GUARDIAN' }]) {
    info = { ...info, ...patch };
    const view = await open();
    await press(view, 'Sí, es mi correo');
    expect(heading(view)).toBe('Ahora no se puede terminar');
  }
});

it('usado, caducado o anulado: el mismo mensaje', async () => {
  info = json({ code: 'PORTAL_ACTIVATION_INVALID' }, 400);
  expect(heading(await open())).toBe('Este código ya no es válido');
});

it('si la API pide los textos al guardar, se vuelve a empezar con el mismo código', async () => {
  const view = await open();
  await press(view, 'Sí, es mi correo');
  info = { ...info, notices: NOTICES };
  activate = async () => json({ code: 'PORTAL_NOTICES_REQUIRED' }, 400);
  await send(view);
  expect(heading(view)).toBe('¿Es este tu correo?');
  await press(view, 'Sí, es mi correo');
  expect(view.find('input', (p) => p.type === 'checkbox').props.checked).toBe(false);
});

it('sin respuesta al guardar y código gastado después: dice que puede estar guardada', async () => {
  const view = await open();
  await press(view, 'Sí, es mi correo');
  activate = async () => { throw new TypeError('red'); };
  await send(view);
  expect(view.text()).toContain('No hemos podido confirmar');
  activate = async () => json({ code: 'PORTAL_ACTIVATION_INVALID' }, 400);
  await send(view);
  expect(heading(view)).toBe('Puede que tu contraseña ya esté guardada');
});

it('contraseña nueva: avisa de que se cierran las sesiones abiertas', async () => {
  info.isReset = true;
  const view = await open();
  await press(view, 'Sí, es mi correo');
  expect(heading(view)).toBe('Elige una contraseña nueva');
  expect(view.text()).toContain('se cerrarán todas las sesiones');
});

it('en el equipo de la consulta pide no guardar la contraseña y no ofrece entrar', async () => {
  const view = await open('&equipo=consulta');
  await press(view, 'Sí, es mi correo');
  expect(view.text()).toContain('tu profesional se queda contigo');
  expect(view.find('input', (p) => p.name === 'password').props.autoComplete).toBe('off');
  expect(() => view.find('input', (p) => p.autoComplete === 'username')).toThrow();
  await send(view);
  expect(heading(view)).toBe('Cuenta lista');
  expect(view.text()).toContain('Ya puedes entrar desde tu dispositivo');
  expect(() => view.find('a')).toThrow();
});

/** Escribir otro código en la barra: el navegador no recarga, solo cambia el fragmento. */
const NEXT = 'n'.repeat(43);
const type = async (view: View, hash: string) => { g.window.location.hash = hash; onHash(); await view.settle(); };

it('otro código escrito en la misma pestaña: se lee, sale de la dirección y se empieza de cero', async () => {
  info.notices = NOTICES;
  const view = await open('&equipo=consulta');
  await press(view, 'Sí, es mi correo');
  await tick(view, 0);
  info = { ...info, email: 'berta@example.test' };
  await type(view, `#t=${NEXT}`);
  expect(g.window.location.hash).toBe('');
  expect(calls[1].body).toEqual({ token: NEXT });
  expect(heading(view)).toBe('¿Es este tu correo?');
  expect(view.text()).toContain('berta@example.test');
  expect(view.text()).toContain('Estás en el equipo de tu consulta');
  await press(view, 'Sí, es mi correo');
  expect(view.find('input', (p) => p.type === 'checkbox').props.checked).toBe(false);
  await type(view, '#t=corto');
  expect(g.window.location.hash).toBe('');
  expect(heading(view)).toBe('Este enlace no está completo');
});

it('lo que conteste la API sobre el código anterior no pisa al nuevo', async () => {
  const view = await open();
  await press(view, 'Sí, es mi correo');
  let answer!: (r: Response) => void;
  activate = () => new Promise((resolve) => { answer = resolve; });
  await send(view);
  await type(view, `#t=${NEXT}`);
  answer(json({ ok: true }));
  await view.settle();
  expect(heading(view)).toBe('¿Es este tu correo?');
  await press(view, 'Sí, es mi correo');
  activate = async () => json({ ok: true });
  await send(view);
  expect(calls[calls.length - 1].body.token).toBe(NEXT);
  expect(heading(view)).toBe('Cuenta lista');
});
