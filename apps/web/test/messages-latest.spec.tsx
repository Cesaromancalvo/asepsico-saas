import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import type { ReactNode } from 'react';

/* Mensajes: lo que se ve, lo que se escribe y a quién se envía son siempre del mismo paciente. Datos ficticios. */

jest.mock('next/link', () => ({ __esModule: true, default: ({ children }: { children: ReactNode }) => children }));
let mockSearch = '';
jest.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams(mockSearch) }));
jest.mock('../components/Sidebar', () => ({ __esModule: true, default: () => null }));
let mockTreating = true;
jest.mock('../lib/clinical', () => ({
  ...(jest.requireActual('../lib/clinical') as object),
  useViewer: () => mockViewer,
  fetchPatientClinicalAccess: async () => ({ treating: mockTreating }),
}));
const mockViewer = { userId: 't1', role: 'OWNER', isClinician: true };

import MessagesPage from '../app/messages/page';
import { mount } from './mini-render';

const globals = globalThis as any;
const saved = { window: globals.window, document: globals.document, FormData: globals.FormData, fetch: globals.fetch };
const PEOPLE = { a: 'Ana', b: 'Berta', c: 'Carla' } as Record<string, string>;
/** Id de paciente con la forma de los de verdad. */
const P = (id: string) => `c${id.repeat(24)}`;
const row = (id: string, extra = {}) => ({
  id, status: 'OPEN', patientCanReply: true, updatedAt: '2027-01-05T09:00:00.000Z', canReadMessages: true, unreadCount: 0, messages: [],
  patient: { id: P(id), firstName: PEOPLE[id], lastName: 'Ficticia' }, ...extra,
});
const thread = (id: string, text = `HILO-DE-${PEOPLE[id]}`) => ({ ...row(id), messages: [{ id: `m-${id}`, body: text, senderType: 'PATIENT', createdAt: '2027-01-05T09:00:00.000Z' }] });

type Call = { method: string; path: string; body: any; done: boolean; answer: (body?: unknown, status?: number) => Promise<void> };
let offline = false;
let failures = 0;
let calls: Call[];
let rows: unknown[];
let view: ReturnType<typeof mount>;

beforeEach(() => {
  offline = false;
  failures = 0;
  calls = [];
  rows = [row('a'), row('b'), row('c')];
  mockTreating = true;
  mockSearch = '';
  globals.window = { location: { search: '', pathname: '/messages/' }, confirm: () => true, history: { replaceState: () => { mockSearch = ''; } }, addEventListener: () => undefined, removeEventListener: () => undefined };
  globals.document = { cookie: '' };
  // Formulario sin controlar (versión anterior): el texto que hay en la caja.
  globals.FormData = class { get() { return 'Texto escrito'; } };
  globals.fetch = (url: string, init?: RequestInit) => new Promise((resolve, reject) => {
    const path = String(url).replace(/^.*\/v1/, '');
    const reply = (body: unknown, status = 200) => resolve(new Response(JSON.stringify(body), { status }));
    const method = init?.method ?? 'GET';
    if (method === 'GET' && path === '/messages') { reply(rows); return; }
    if (offline && method !== 'GET') { failures += 1; reject(new TypeError('Failed to fetch')); return; }
    const call: Call = { method, path, body: init?.body ? JSON.parse(String(init.body)) : null, done: false, answer: async (body = {}, status) => { call.done = true; reply(body, status); await view.settle(); } };
    calls.push(call);
  });
});
afterEach(() => { Object.assign(globals, saved); });

async function open(search = '') {
  globals.window.location.search = search;
  mockSearch = search;
  view = mount(<MessagesPage />);
  await view.settle();
  if (!search) await choose('a'); // al entrar no se abre ninguna
}
const choose = async (id: string) => { view.find('button', (p, text) => String(p.className).startsWith('conversation-row') && text.includes(PEOPLE[id])).props.onClick(); await view.settle(); };
const pending = (path: string, method = 'GET') => {
  const call = calls.find((c) => c.path === path && c.method === method && !c.done);
  if (!call) throw new Error(`Sin petición pendiente: ${method} ${path}`);
  return call;
};
const header = () => view.find('header', (p) => p.className === 'thread-header');
const shown = () => view.text();
const write = async (text: string) => { view.find('textarea').props.onChange?.({ target: { value: text } }); await view.settle(); };
const submit = async () => { void view.find('form').props.onSubmit({ preventDefault: () => undefined, currentTarget: { reset: () => undefined } }); await view.settle(); };
const searchFor = async (text: string) => { view.find('input').props.onChange({ target: { value: text } }); await view.settle(); };
const draft = () => view.find('textarea').props.value;

describe('Mensajes con respuestas desordenadas', () => {
  it('al elegir otro paciente desaparece el hilo anterior, y su respuesta tardía no vuelve a ponerlo', async () => {
    await open();
    await choose('b');
    await pending('/messages/b').answer(thread('b'));
    await pending('/messages/a').answer(thread('a'));
    expect(shown()).toContain('HILO-DE-Berta');
    expect(shown()).not.toContain('HILO-DE-Ana');
    expect(header()).toBeTruthy();
    await choose('c');
    expect(shown()).not.toContain('HILO-DE-');
    expect(() => view.find('form')).toThrow();
  });

  it('se envía al paciente que se ve', async () => {
    await open();
    await choose('b');
    await pending('/messages/b').answer(thread('b'));
    await pending('/messages/a').answer(thread('a'));
    const visible = shown().includes('HILO-DE-Ana') ? 'a' : 'b';
    await write('Texto escrito');
    await submit();
    expect(calls.filter((c) => c.method === 'POST').map((c) => [c.path, c.body])).toEqual([[`/messages/${visible}`, { body: 'Texto escrito', patientId: P('b') }]]);
  });

  it('un error tardío del paciente anterior no sale en el actual', async () => {
    await open();
    await choose('b');
    await pending('/messages/b').answer(thread('b'));
    await pending('/messages/a').answer({ message: 'FALLO-DE-ANA' }, 500);
    expect(shown()).not.toContain('FALLO-DE-ANA');
    expect(shown()).toContain('HILO-DE-Berta');
  });

  it('el borrador se queda con su paciente', async () => {
    await open();
    await pending('/messages/a').answer(thread('a'));
    await write('Solo para Ana');
    await choose('b');
    await pending('/messages/b').answer(thread('b'));
    expect(draft()).toBe('');
    await choose('a');
    await pending('/messages/a').answer(thread('a'));
    expect(draft()).toBe('Solo para Ana');
  });

  it('cambiar de paciente con un envío en curso: ni cambia el hilo ni toca el otro borrador', async () => {
    await open();
    await pending('/messages/a').answer(thread('a'));
    await write('Solo para Ana');
    await submit();
    await choose('b');
    await pending('/messages/b').answer(thread('b'));
    await write('Solo para Berta');
    await submit(); // sigue en curso el de Ana
    expect(calls.filter((c) => c.method === 'POST').map((c) => c.path)).toEqual(['/messages/a']);
    await pending('/messages/a', 'POST').answer();
    expect(shown()).toContain('HILO-DE-Berta');
    expect(draft()).toBe('Solo para Berta');
    // No se vuelve a pedir el hilo de Ana: la API marcaría como leído algo que nadie ve.
    expect(calls.filter((c) => c.method === 'GET' && c.path === '/messages/a')).toHaveLength(1);
    await choose('a');
    await pending('/messages/a').answer(thread('a'));
    expect(draft()).toBe('');
  });

  it('segundo camino: enviar a Ana y pasar a Berta mientras se envía; el siguiente mensaje va a quien se ve', async () => {
    await open();
    await pending('/messages/a').answer(thread('a'));
    await write('Primero');
    await submit();
    await choose('b');
    await pending('/messages/b').answer(thread('b'));
    await pending('/messages/a', 'POST').answer();
    const reload = calls.find((c) => c.method === 'GET' && c.path === '/messages/a' && !c.done);
    await reload?.answer(thread('a'));
    const visible = shown().includes('HILO-DE-Ana') ? 'a' : 'b';
    await write('Segundo');
    await submit();
    expect(calls.filter((c) => c.method === 'POST').map((c) => c.path)).toEqual(['/messages/a', `/messages/${visible}`]);
    expect(visible).toBe('b');
  });

  it.each([['Bloquear respuestas', { patientCanReply: false }], ['Cerrar conversación', { status: 'CLOSED' }], ['Archivar', { status: 'ARCHIVED' }]])('«%s» actúa sobre la conversación que se ve', async (label, body) => {
    await open();
    await choose('b');
    await pending('/messages/b').answer(thread('b'));
    await pending('/messages/a').answer(thread('a'));
    const visible = shown().includes('HILO-DE-Ana') ? 'a' : 'b';
    view.find('button', (_p, text) => text === label).props.onClick();
    await view.settle();
    expect(calls.filter((c) => c.method === 'PATCH').map((c) => [c.path, c.body])).toEqual([[`/messages/${visible}`, body]]);
  });

  it('«Ver mis mensajes anteriores»: ni el hilo ni el 403 tardíos salen con otro paciente elegido', async () => {
    for (const status of [200, 403]) {
      calls = [];
      rows = [row('a', { canReadMessages: false }), row('b')];
      await open();
      await pending(`/patients/${P('a')}`).answer({ summary: {} });
      view.find('button', (_p, text) => text === 'Ver mis mensajes anteriores').props.onClick();
      await view.settle();
      await choose('b');
      await pending('/messages/b').answer(thread('b'));
      await pending('/messages/a').answer(status === 200 ? thread('a') : { message: 'x' }, status);
      expect(shown()).toContain('HILO-DE-Berta');
      expect(shown()).not.toContain('HILO-DE-Ana');
      expect(shown()).not.toContain('No hay mensajes tuyos');
    }
  });

  it('búsqueda: solo cuenta la última, también si la anterior falla tarde', async () => {
    await open();
    await pending('/messages/a').answer(thread('a'));
    const search = async (text: string) => { view.find('input').props.onChange({ target: { value: text } }); await view.settle(); };
    await search('b');
    await search('be');
    await search('ber');
    await pending('/messages?q=ber').answer([row('b')]);
    await pending('/messages?q=b').answer([row('a'), row('b')]);
    await pending('/messages?q=be').answer({ message: 'FALLO-TARDIO' }, 500);
    expect(shown()).not.toContain('Ana Ficticia');
    expect(shown()).not.toContain('FALLO-TARDIO');
  });

  it('si falla un envío del paciente anterior, dice de quién es y conserva el texto', async () => {
    await open();
    await pending('/messages/a').answer(thread('a'));
    await write('Solo para Ana');
    await submit();
    await choose('b');
    await pending('/messages/b').answer(thread('b'));
    await pending('/messages/a', 'POST').answer({ message: 'La conversación está cerrada' }, 400);
    expect(shown()).toContain('No se ha enviado tu mensaje a Ana Ficticia. La conversación está cerrada');
    await choose('a');
    await pending('/messages/a').answer(thread('a'));
    expect(draft()).toBe('Solo para Ana');
  });

  it('archivar un paciente y pasar a otro no cierra el que se ve', async () => {
    await open();
    await pending('/messages/a').answer(thread('a'));
    view.find('button', (_p, text) => text === 'Archivar').props.onClick();
    await view.settle();
    await choose('b');
    await pending('/messages/b').answer(thread('b'));
    rows = [row('b'), row('c')];
    await pending('/messages/a', 'PATCH').answer();
    const reload = calls.find((c) => c.method === 'GET' && c.path === '/messages/a' && !c.done);
    await reload?.answer(thread('a'));
    expect(shown()).toContain('HILO-DE-Berta');
  });

  it('al llegar desde una ficha solo se abre (y se marca como leído) ese paciente', async () => {
    globals.window.location.search = `?patientId=${P('b')}`;
    mockTreating = false;
    await open(`?patientId=${P('b')}`);
    expect(calls.map((c) => c.path)).toEqual(['/messages/b']);
  });

  it('dos envíos seguidos, antes de que se repinte el botón: un solo POST', async () => {
    await open();
    await pending('/messages/a').answer(thread('a'));
    await write('Una vez');
    const form = view.find('form');
    const event = { preventDefault: () => undefined, currentTarget: { reset: () => undefined } };
    void form.props.onSubmit(event);
    void form.props.onSubmit(event);
    await view.settle();
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(1);
    await pending('/messages/a', 'POST').answer();
    await pending('/messages/a').answer(thread('a'));
    await write('Otra');
    await submit();
    expect(calls.filter((c) => c.method === 'POST').map((c) => c.body.body)).toEqual(['Una vez', 'Otra']);
  });

  it('si se corta la red no afirma que no se envió, y conserva el texto', async () => {
    await open();
    await pending('/messages/a').answer(thread('a'));
    await write('Texto');
    offline = true;
    await submit();
    expect(failures).toBe(1);
    expect(shown()).toContain('No hemos podido confirmar el envío. Vuelve a enviarlo sin cambiar el texto: si ya llegó, no se duplicará.');
    expect(shown()).not.toContain('Failed to fetch');
    expect(draft()).toBe('Texto');
  });

  it('un fallo del servidor tampoco permite afirmarlo; si ya se ve a otra, dice de quién es', async () => {
    await open();
    await pending('/messages/a').answer(thread('a'));
    await write('Texto');
    await submit();
    await choose('b');
    await pending('/messages/b').answer(thread('b'));
    await pending('/messages/a', 'POST').answer({ message: 'Internal server error' }, 502);
    expect(shown()).toContain('No hemos podido confirmar el envío a Ana Ficticia. Vuelve a enviarlo sin cambiar el texto: si ya llegó, no se duplicará.');
    expect(shown()).not.toContain('No se ha enviado');
  });

  it('un cambio en la conversación sin confirmar tampoco se da por fallido', async () => {
    await open();
    await pending('/messages/a').answer(thread('a'));
    offline = true;
    view.find('button', (_p, text) => text === 'Bloquear respuestas').props.onClick();
    await view.settle();
    expect(shown()).toContain('No hemos podido confirmar el cambio en la conversación. Compruébala antes de repetirlo.');
  });

  it('ya en Mensajes, pulsar el aviso de otra paciente abre la suya; elegir a mano después también manda', async () => {
    mockTreating = false;
    await open(`?patientId=${P('a')}`);
    await pending('/messages/a').answer(thread('a'));
    mockSearch = `?patientId=${P('b')}`;
    view.update(<MessagesPage />);
    await view.settle();
    await pending('/messages/b').answer(thread('b'));
    expect(shown()).toContain('HILO-DE-Berta');
    await choose('c');
    await pending('/messages/c').answer(thread('c'));
    expect(shown()).toContain('HILO-DE-Carla');
  });

  it.each([
    ['un envío', async () => { await write('Texto'); await submit(); }, 'POST', 'send'],
    ['un cambio', async () => { view.find('button', (_p, text) => text === 'Cerrar conversación').props.onClick(); await view.settle(); }, 'PATCH', 'actions'],
  ])('si falla %s, el aviso sale una sola vez y dentro de la conversación', async (_name, act, method, at) => {
    await open();
    await pending('/messages/a').answer(thread('a'));
    await act();
    await pending('/messages/a', method).answer({ message: 'MOTIVO' }, 400);
    expect(shown().split('MOTIVO')).toHaveLength(2);
    const composer = view.find('form');
    const inside = JSON.stringify(composer.children, (key, value) => (key === 'props' ? { role: value.role } : value));
    expect(inside.includes('MOTIVO')).toBe(at === 'send');
    expect(inside.includes('alert')).toBe(at === 'send');
    await choose('b');
    expect(shown()).not.toContain('MOTIVO');
  });

  it.each([['un envío', 'POST'], ['un cambio', 'PATCH']])('%s que termina mientras se busca: la conversación que queda fuera se cierra y no vuelve sola', async (_name, method) => {
    await open();
    await pending('/messages/a').answer(thread('a'));
    if (method === 'POST') { await write('Texto'); await submit(); } else { view.find('button', (_p, text) => text === 'Cerrar conversación').props.onClick(); await view.settle(); }
    await searchFor('Ber');
    const search = pending('/messages?q=Ber');
    await pending('/messages/a', method).answer();
    const reload = calls.filter((c) => c.path === '/messages?q=Ber')[1]; // la recarga anula la petición de la búsqueda
    await search.answer([row('b')]);
    await reload.answer([row('b')]);
    await pending('/messages/a').answer(thread('a'));
    const asked = calls.length;
    await searchFor(''); // al borrar el texto ni se ve ni se vuelve a pedir
    expect(shown()).toContain('Selecciona una conversación');
    expect(calls).toHaveLength(asked);
  });

  it('archivar la conversación que se ve no abre otra', async () => {
    await open();
    await pending('/messages/a').answer(thread('a'));
    view.find('button', (_p, text) => text === 'Archivar').props.onClick();
    await view.settle();
    rows = [row('b'), row('c')];
    await pending('/messages/a', 'PATCH').answer();
    expect(calls.filter((c) => !c.done)).toEqual([]);
    expect(shown()).toContain('Selecciona una conversación');
  });

  it.each([['otra paciente', 'a'], ['la misma, por segunda vez', 'b']])('con «Ana» en el buscador, el aviso de Berta limpia la búsqueda y la abre (antes se veía a %s)', async (_n, before) => {
    mockTreating = false;
    await open(`?patientId=${P(before)}`);
    await pending(`/messages/${before}`).answer(thread(before));
    await searchFor('Ana');
    await pending('/messages?q=Ana').answer([row('a')]);
    mockSearch = `?patientId=${P('b')}`;
    view.update(<MessagesPage />);
    await view.settle();
    await pending('/messages/b').answer(thread('b'));
    expect(view.find('input').props.value).toBe('');
    expect(shown()).toContain('HILO-DE-Berta');
  });

  it('buscar antes de que termine de cargar tampoco abre ninguna', async () => {
    await open(`?patientId=${P('b')}`);
    await searchFor('Ana');
    await pending(`/patients/${P('b')}/conversation`, 'POST').answer({ id: 'b', status: 'OPEN' });
    for (const call of calls.filter((c) => c.path === '/messages?q=Ana')) await call.answer([row('a')]);
    expect(calls.some((c) => /^\/messages\/./.test(c.path))).toBe(false);
  });

  it('si el paciente pedido no tiene conversación, no se abre la de otro', async () => {
    mockTreating = false;
    rows = [row('b')];
    await open(`?patientId=${P('a')}`);
    expect(calls).toEqual([]);
    await choose('b');
    await pending('/messages/b').answer(thread('b'));
    mockSearch = `?patientId=${P('c')}`; // tampoco si ya se veía otra
    view.update(<MessagesPage />);
    await view.settle();
    expect(shown()).not.toContain('HILO-DE-Berta');
  });

  it('un «patientId» manipulado en la dirección no llega a la API', async () => {
    await open('?patientId=../sessions');
    expect(calls).toEqual([]);
  });

  it('al entrar desde el menú no se abre (ni se marca como leída) ninguna conversación', async () => {
    view = mount(<MessagesPage />);
    await view.settle();
    expect(shown()).toContain('Ana Ficticia');
    expect(shown()).toContain('Selecciona una conversación');
    expect(calls).toEqual([]);
  });

  it('si la búsqueda deja fuera la conversación abierta, se cierra y no vuelve sola; su borrador se conserva', async () => {
    await open();
    await pending('/messages/a').answer(thread('a'));
    await write('Sin enviar');
    await searchFor('Ana');
    await pending('/messages?q=Ana').answer([row('a')]);
    expect(shown()).toContain('HILO-DE-Ana'); // sigue en la lista: sigue abierta
    await searchFor('Ber');
    await pending('/messages?q=Ber').answer([row('b')]);
    expect(shown()).toContain('Selecciona una conversación');
    await searchFor('');
    expect(shown()).toContain('Selecciona una conversación');
    expect(calls.filter((c) => c.path === '/messages/a')).toHaveLength(1);
    await choose('a');
    await pending('/messages/a').answer(thread('a'));
    expect(draft()).toBe('Sin enviar');
  });

  it('si la búsqueda cierra la conversación cuyo envío ha fallado, el aviso sigue a la vista y dice de quién es', async () => {
    await open();
    await pending('/messages/a').answer(thread('a'));
    await write('Para Ana');
    await submit();
    await searchFor('Ber');
    await pending('/messages/a', 'POST').answer({ message: 'La conversación está cerrada' }, 400);
    expect(shown()).not.toContain('Ana Ficticia. La conversación está cerrada'); // aún se ve su hilo: ahí
    expect(shown()).toContain('La conversación está cerrada');
    await pending('/messages?q=Ber').answer([row('b')]);
    expect(shown()).toContain('No se ha enviado tu mensaje a Ana Ficticia. La conversación está cerrada');
    await choose('b');
    expect(shown()).not.toContain('Ana Ficticia');
  });

  it('archivar mientras se busca: se cierra, y la lista es la de la última búsqueda', async () => {
    await open();
    await pending('/messages/a').answer(thread('a'));
    view.find('button', (_p, text) => text === 'Archivar').props.onClick();
    await view.settle();
    await searchFor('Ana');
    const early = pending('/messages?q=Ana');
    await pending('/messages/a', 'PATCH').answer();
    await pending('/messages?q=Ana').answer([row('a')]); // la búsqueda, de antes de archivarla, llega primero
    expect(early.done).toBe(true);
    await pending('/messages?q=Ana').answer([]);
    expect(shown()).toContain('Selecciona una conversación');
    expect(shown()).not.toContain('Ana Ficticia');
  });

  it.each([['quien la trata', false, false], ['quien solo conserva la lectura', true, true]])('al abrirla deja de contar los mensajes sin leer: %s', async (_name, readOnly, counted) => {
    rows = [row('a', { unreadCount: 1 }), row('b')];
    await open();
    expect(shown()).toContain('1 sin leer');
    await pending('/messages/a').answer({ ...thread('a'), readOnly });
    expect(shown().includes('1 sin leer')).toBe(counted);
  });

  describe('la conversación del paciente de la ficha está archivada', () => {
    beforeEach(async () => {
      rows = [row('b')];
      await open(`?patientId=${P('a')}`);
      await pending(`/patients/${P('a')}/conversation`, 'POST').answer({ id: 'a', status: 'ARCHIVED' });
    });

    it('lo dice, no abre la de otro paciente y no la reabre sola', () => {
      expect(shown()).toContain('Conversación archivada');
      expect(calls.filter((c) => !c.done)).toEqual([]);
      expect(calls.some((c) => c.method === 'PATCH' || c.path === '/messages/b')).toBe(false);
    });

    it('«Reabrir» la abre; si falla, lo dice y se puede repetir', async () => {
      const press = async () => { view.find('button', (_p, text) => text === 'Reabrir').props.onClick(); await view.settle(); };
      await press();
      await pending('/messages/a', 'PATCH').answer({ message: 'x' }, 503);
      expect(shown()).toContain('No hemos podido confirmar que se haya reabierto');
      await press();
      rows = [row('a'), row('b')];
      expect(pending('/messages/a', 'PATCH').body).toEqual({ status: 'OPEN' });
      await pending('/messages/a', 'PATCH').answer();
      await pending('/messages/a').answer(thread('a'));
      expect(shown()).toContain('HILO-DE-Ana');
      expect(shown()).not.toContain('Conversación archivada');
    });

    it('buscar no abre ninguna conversación ni quita el aviso', async () => {
      await searchFor('Ber');
      await pending('/messages?q=Ber').answer([row('b')]);
      await searchFor('');
      expect(calls.some((c) => c.path === '/messages/b')).toBe(false);
      expect(shown()).toContain('Conversación archivada');
    });

    it('elegir otra conversación quita el aviso', async () => {
      await choose('b');
      await pending('/messages/b').answer(thread('b'));
      expect(shown()).not.toContain('Conversación archivada');
    });
  });

  describe('estado de la conversación', () => {
    const show = async (extra: object) => {
      await open();
      await pending('/messages/a').answer({ ...thread('a'), ...extra });
    };

    it.each([true, false])('cerrada: no dice si el paciente puede responder ni deja cambiarlo (patientCanReply: %s)', async (patientCanReply) => {
      await show({ status: 'CLOSED', patientCanReply });
      expect(shown()).toContain('Conversación cerrada');
      expect(shown()).not.toMatch(/puede responder|bloqueadas|Bloquear respuestas|Permitir respuestas/);
      expect(shown()).toContain('Reabrir conversación');
    });

    it('abierta: lo dice y deja cambiarlo', async () => {
      await show({ patientCanReply: true });
      expect(shown()).toContain('Conversación abierta · El paciente puede responder');
      expect(shown()).toContain('Bloquear respuestas');
    });

    it('abierta con las respuestas bloqueadas: lo dice y deja permitirlas', async () => {
      await show({ patientCanReply: false });
      expect(shown()).toContain('Conversación abierta · Respuestas del paciente bloqueadas');
      expect(shown()).toContain('Permitir respuestas');
    });
  });

  describe('en el móvil se ve la lista o la conversación', () => {
    const page = () => String(view.find('main').props.className).split(' ');
    const back = async () => { view.find('button', (p) => p.className === 'thread-back').props.onClick(); await view.settle(); };

    it('desde la ficha se ve la conversación desde el principio, sin pasar por la lista', async () => {
      await open(`?patientId=${P('a')}`);
      expect(page()).toEqual(expect.arrayContaining(['conversation-open', 'conversation-opening']));
      expect(shown()).toContain('Cargando conversación…');
      await pending(`/patients/${P('a')}/conversation`, 'POST').answer({ id: 'a', status: 'OPEN' });
      await pending('/messages/a').answer(thread('a'));
      expect(page()).toContain('conversation-open');
      expect(page()).not.toContain('conversation-opening');
    });

    it('sin elegir ninguna se ve la lista, y al volver a ella se conserva lo escrito', async () => {
      mockSearch = '';
      view = mount(<MessagesPage />);
      await view.settle();
      expect(page()).toEqual(['messages-page']);
      await choose('a');
      await pending('/messages/a').answer(thread('a'));
      await write('A medias');
      await back();
      expect(page()).toEqual(['messages-page']);
      expect(shown()).not.toContain('HILO-DE-Ana');
      await choose('a');
      await pending('/messages/a').answer(thread('a'));
      expect(draft()).toBe('A medias');
    });

    it('volver mientras se carga deja la lista: la conversación no se abre después', async () => {
      await open(`?patientId=${P('a')}`);
      await back();
      await pending(`/patients/${P('a')}/conversation`, 'POST').answer({ id: 'a', status: 'OPEN' });
      expect(page()).toEqual(['messages-page']);
      expect(calls.some((c) => c.path === '/messages/a')).toBe(false);
    });

    it('si la conversación de la ficha no se puede cargar, queda la lista con el error', async () => {
      await open(`?patientId=${P('a')}`);
      await pending(`/patients/${P('a')}/conversation`, 'POST').answer({ message: 'FALLO-AL-ABRIR' }, 500);
      expect(page()).toEqual(['messages-page']);
      expect(shown()).toContain('FALLO-AL-ABRIR');
    });

    it('al archivarla queda la lista, ya sin su fila aunque la recarga no haya llegado', async () => {
      await open();
      await pending('/messages/a').answer(thread('a'));
      view.find('button', (_p, text) => text === 'Archivar').props.onClick();
      await view.settle();
      const reload = globals.fetch;
      globals.fetch = (url: string, init?: RequestInit) => (init?.method ? reload(url, init) : new Promise(() => undefined));
      await pending('/messages/a', 'PATCH').answer();
      expect(page()).toEqual(['messages-page']);
      expect(() => view.find('button', (p) => p['data-conversation'] === 'a')).toThrow();
      expect(view.find('button', (p) => p['data-conversation'] === 'b')).toBeTruthy();
    });

    it('de una archivada también se vuelve a la lista', async () => {
      await open(`?patientId=${P('a')}`);
      await pending(`/patients/${P('a')}/conversation`, 'POST').answer({ id: 'a', status: 'ARCHIVED' });
      expect(page()).toContain('conversation-open');
      await back();
      expect(page()).toEqual(['messages-page']);
      expect(shown()).not.toContain('Conversación archivada');
    });
  });

  describe('«atrás» del teléfono', () => {
    let entries: { state: any; url: string }[];
    let at: number;
    let onPop: () => void;

    /** Historial como el del navegador: `back` avisa con «popstate». La ficha es la entrada anterior a Mensajes. */
    beforeEach(() => {
      const w = globals.window;
      globals.document.documentElement = {};
      const put = (url?: string) => { const [pathname, search = ''] = (url ?? entries[at].url).split('?'); w.location.pathname = pathname; w.location.search = search && `?${search}`; mockSearch = w.location.search; };
      const go = (to: number) => { at = to; put(); onPop(); };
      w.matchMedia = () => ({ matches: true });
      w.scrollTo = () => undefined;
      w.innerHeight = 800;
      w.addEventListener = (type: string, fn: () => void) => { if (type === 'popstate') onPop = fn; };
      w.history = {
        get state() { return entries[at].state; },
        replaceState: (state: any, _t: string, url: string) => { entries[at] = { state, url }; put(); },
        pushState: (state: any, _t: string, url: string) => { entries = [...entries.slice(0, at + 1), { state, url }]; at += 1; put(); },
        back: () => go(at - 1), forward: () => go(at + 1),
      };
    });
    const enter = async (search = '', state: any = null) => {
      entries = [{ state: null, url: '/patients/view/' }, { state, url: `/messages/${search}` }];
      at = 1;
      mockSearch = search;
      globals.window.location.search = search;
      view = mount(<MessagesPage />);
      await view.settle();
    };
    const press = async (way: 'back' | 'forward' = 'back') => { globals.window.history[way](); await view.settle(); };
    const inList = () => String(view.find('main').props.className) === 'messages-page';
    const load = async (id: string) => { await pending(`/messages/${id}`).answer(thread(id)); };

    it('dos pacientes: cada texto sigue con quien se escribió y llega solo a su conversación', async () => {
      await enter();
      await choose('a'); await load('a');
      await write('Texto para Ana');
      await press();
      expect(inList()).toBe(true);
      expect(shown()).not.toContain('HILO-DE-Ana');

      await choose('b'); await load('b');
      expect(shown()).toContain('HILO-DE-Berta');
      expect(draft()).toBe('');
      await write('Texto para Berta');
      await press();

      await choose('a'); await load('a');
      expect(shown()).toContain('HILO-DE-Ana');
      expect(draft()).toBe('Texto para Ana');
      await submit();
      await pending('/messages/a', 'POST').answer();
      await load('a');
      expect(draft()).toBe('');
      await press();

      await choose('b'); await load('b');
      expect(draft()).toBe('Texto para Berta');
      await submit();
      await pending('/messages/b', 'POST').answer();
      expect(calls.filter((c) => c.method === 'POST').map((c) => [c.path, c.body])).toEqual([
        ['/messages/a', { body: 'Texto para Ana', patientId: P('a') }],
        ['/messages/b', { body: 'Texto para Berta', patientId: P('b') }],
      ]);
      // En el historial solo queda el identificador, y nada en la dirección.
      expect(entries.slice(1)).toEqual([{ state: null, url: '/messages/' }, { state: { conversation: 'b' }, url: '/messages/' }]);
    });

    it('desde la ficha, «atrás» devuelve a la ficha; si antes se ha ido a la lista, pasa por ella', async () => {
      await enter(`?patientId=${P('a')}`);
      await pending(`/patients/${P('a')}/conversation`, 'POST').answer({ id: 'a', status: 'OPEN' });
      await load('a');
      expect(entries).toHaveLength(2); // sin entrada propia: la anterior es la ficha
      view.find('button', (p) => p.className === 'thread-back').props.onClick(); await view.settle();
      expect(inList()).toBe(true);
      expect([at, entries.length]).toEqual([1, 2]);
      await choose('b'); await load('b');
      await press();
      expect([inList(), at]).toEqual([true, 1]);
    });

    it('al salir hacia otra pantalla no se toca la conversación mientras llega', async () => {
      await enter(`?patientId=${P('a')}`);
      await pending(`/patients/${P('a')}/conversation`, 'POST').answer({ id: 'a', status: 'OPEN' });
      await load('a');
      await press();
      expect(entries[at].url).toBe('/patients/view/');
      expect(inList()).toBe(false);
    });

    it('«Todas las conversaciones» y archivar no dejan una entrada de más', async () => {
      await enter();
      await choose('a'); await load('a');
      view.find('button', (p) => p.className === 'thread-back').props.onClick(); await view.settle();
      expect([inList(), at]).toEqual([true, 1]);
      await choose('b'); await load('b');
      view.find('button', (_p, text) => text === 'Archivar').props.onClick(); await view.settle();
      await pending('/messages/b', 'PATCH').answer();
      expect([inList(), at]).toEqual([true, 1]);
    });

    it('«adelante» la vuelve a abrir; si ya no está, queda la lista', async () => {
      await enter();
      await choose('a'); await load('a');
      await press(); await press('forward');
      await load('a');
      expect(shown()).toContain('HILO-DE-Ana');
      await press();
      rows = [row('b')];
      await searchFor('');
      await press('forward');
      expect([inList(), entries[at].state]).toEqual([true, null]);
    });

    it('al volver de la ficha a la que se fue desde una conversación, sigue abierta la misma', async () => {
      await enter('', { conversation: 'b' });
      await load('b');
      expect(shown()).toContain('HILO-DE-Berta');
      expect(calls.map((c) => c.path)).toEqual(['/messages/b']);
    });

    it('en escritorio no se añade nada al historial', async () => {
      globals.window.matchMedia = () => ({ matches: false });
      await enter();
      await choose('a'); await load('a');
      expect(entries).toHaveLength(2);
      expect(entries[1].state).toBeNull();
    });
  });

  describe('se llega al primer mensaje sin leer o, si no hay, al último', () => {
    // Cada mensaje mide 100: el desplazamiento dice cuál queda arriba, con 8 de margen.
    const message = (n: number, senderType: string, readByProfessionalAt: string | null) => ({ id: `m${n}`, body: `Texto ${n}`, senderType, createdAt: '2027-01-05T09:00:00.000Z', readByProfessionalAt });
    const READ = '2027-01-05T10:00:00.000Z';
    const old = Array.from({ length: 5 }, (_, n) => message(n, n % 2 ? 'PROFESSIONAL' : 'PATIENT', READ));
    const fresh = [message(5, 'PATIENT', null), message(6, 'PROFESSIONAL', READ), message(7, 'PATIENT', null)];
    const with_ = (id: string, messages: unknown[]) => ({ ...thread(id), messages });
    let focused: jest.Mock;
    let stream: { scrollTop: number };
    let brought: number[];

    const start = async (mobile = false) => {
      focused = jest.fn(); brought = [];
      const w = globals.window;
      globals.document.documentElement = {};
      w.matchMedia = () => ({ matches: mobile });
      w.scrollTo = () => undefined;
      w.innerHeight = 300;
      w.history.pushState = () => undefined;
      const child = (n: number) => ({ getBoundingClientRect: () => ({ top: n * 100 - stream.scrollTop, bottom: n * 100 + 90 - stream.scrollTop }), scrollIntoView: () => { brought.push(n); } });
      const div = { scrollTop: 0, getBoundingClientRect: () => ({ top: 0 }), children: new Proxy({}, { get: (_t, n) => (Number(n) >= 0 ? child(Number(n)) : undefined) }) };
      stream = div;
      view = mount(<MessagesPage />, (type) => (type === 'div' ? div : { focus: focused, getBoundingClientRect: () => ({ bottom: 0 }), contains: () => false, querySelector: () => null, getClientRects: () => [] }));
      await view.settle();
      await choose('a');
    };

    it('escritorio: con mensajes sin leer, al primero; sin mover el foco', async () => {
      await start();
      await pending('/messages/a').answer(with_('a', [...old, ...fresh]));
      expect(stream.scrollTop).toBe(492);
      expect(focused).not.toHaveBeenCalled();
    });

    it('las burbujas del paciente no llevan la clase de las tarjetas de paciente', async () => {
      await start();
      await pending('/messages/a').answer(with_('a', old));
      expect(view.find('div', (p) => /^message-bubble/.test(p.className ?? '') && p.children[0].props.children === 'Paciente').props.className).toBe('message-bubble');
      expect(view.find('div', (p) => /^message-bubble/.test(p.className ?? '') && p.children[0].props.children === 'Profesional').props.className).toBe('message-bubble professional');
    });

    it('escritorio: todo leído, al último', async () => {
      await start();
      await pending('/messages/a').answer(with_('a', old));
      expect(stream.scrollTop).toBe(392);
    });

    it('móvil: el mismo criterio, con el foco en el nombre', async () => {
      await start(true);
      await pending('/messages/a').answer(with_('a', [...old, ...fresh]));
      expect(brought).toEqual([5]);
      expect(focused).toHaveBeenCalledTimes(1);
    });

    it('sin el dato de lectura, al último', async () => {
      await start();
      await pending('/messages/a').answer(with_('a', [...old, ...fresh].map(({ readByProfessionalAt: _r, ...rest }) => rest)));
      expect(stream.scrollTop).toBe(692);
    });

    it('al volver a una conversación espera a los mensajes nuevos, no se coloca con la copia anterior', async () => {
      await start();
      await pending('/messages/a').answer(with_('a', old));
      await choose('b');
      await choose('a');
      stream.scrollTop = 0;
      expect(shown()).not.toContain('Texto 4');
      await pending('/messages/a').answer(with_('a', [...old, ...fresh]));
      expect(stream.scrollTop).toBe(492);
    });

    it('tras enviar se ve lo nuevo; un cambio sin mensajes nuevos no mueve nada', async () => {
      await start();
      await pending('/messages/a').answer(with_('a', old));
      await write('Texto escrito');
      await submit();
      await pending('/messages/a', 'POST').answer();
      await pending('/messages/a').answer(with_('a', [...old, message(5, 'PROFESSIONAL', READ)]));
      expect(stream.scrollTop).toBe(492);
      stream.scrollTop = 0;
      view.find('button', (_p, text) => text === 'Bloquear respuestas').props.onClick(); await view.settle();
      await pending('/messages/a', 'PATCH').answer();
      await pending('/messages/a').answer(with_('a', [...old, message(5, 'PROFESSIONAL', READ)]));
      expect(stream.scrollTop).toBe(0);
    });
  });

  it('el envío lleva el paciente del hilo que se ve; si la API no lo reconoce, conserva el texto y recarga sin repetir', async () => {
    await open();
    await choose('b');
    await pending('/messages/b').answer(thread('b'));
    await write('Para Berta');
    await submit();
    expect(pending('/messages/b', 'POST').body).toEqual({ body: 'Para Berta', patientId: P('b') });
    await pending('/messages/b', 'POST').answer({ message: 'MOTIVO-DE-LA-API', code: 'CONVERSATION_PATIENT_MISMATCH' }, 409);
    await pending('/messages/b').answer(thread('b', 'HILO-RECARGADO'));
    expect(shown()).toContain('HILO-RECARGADO');
    expect(shown().split('MOTIVO-DE-LA-API')).toHaveLength(2);
    expect(draft()).toBe('Para Berta');
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(1);
  });
});
