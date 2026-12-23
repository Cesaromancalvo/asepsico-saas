import { mount } from './mini-render';

/* Red simulada en la que cada petición espera hasta que el test la contesta, en el orden que quiera. */

export type Call = { method: string; path: string; body: any; done: boolean };
const globals = globalThis as any;
const KEYS = ['window', 'document', 'FormData', 'fetch'] as const;
let saved: Record<string, unknown> = {};
let calls: (Call & { reply: (body: unknown, status: number) => void })[] = [];
let view: ReturnType<typeof mount>;

/** `instant` contesta en el acto lo que no interesa al test (undefined = queda pendiente). */
export function startNetwork(instant: (path: string, method: string) => unknown = () => undefined) {
  saved = Object.fromEntries(KEYS.map((key) => [key, globals[key]]));
  calls = [];
  globals.window = { location: { search: '', pathname: '/', origin: 'https://app.test' }, confirm: () => true, addEventListener: () => undefined, removeEventListener: () => undefined, dispatchEvent: () => true, setInterval: () => 0, clearInterval: () => undefined };
  globals.document = { cookie: '', getElementById: () => null };
  globals.fetch = (url: string, init?: RequestInit) => new Promise((resolve) => {
    const path = String(url).replace(/^.*\/v1/, '');
    const method = init?.method ?? 'GET';
    const reply = (body: unknown, status: number) => resolve(new Response(JSON.stringify(body), { status }));
    const known = instant(path, method);
    if (known !== undefined) { reply(known, 200); return; }
    calls.push({ method, path, body: init?.body ? JSON.parse(String(init.body)) : null, done: false, reply });
  });
}
export function stopNetwork() { Object.assign(globals, saved); }

export async function open(element: React.ReactElement) { view = mount(element); await view.settle(); return view; }
export const sent = (method = 'GET') => calls.filter((c) => c.method === method);
/** Contesta la petición pendiente más antigua cuya ruta contiene `part`. */
export async function answer(part: string, body: unknown = {}, status = 200, method = 'GET') {
  const call = calls.find((c) => c.path.includes(part) && c.method === method && !c.done);
  if (!call) throw new Error(`Sin petición pendiente: ${method} ${part}`);
  call.done = true;
  call.reply(body, status);
  await view.settle();
}
export async function press(label: string) { view.find('button', (_p, text) => text === label).props.onClick(); await view.settle(); }
/** Cambia un selector o un campo SIN esperar: `text()` es el primer pintado tras el cambio. */
export function pick(type: string, value: string, match: (props: Record<string, any>) => boolean = () => true) {
  const node = view.find(type, match);
  if (node.props.disabled) throw new Error('Deshabilitado');
  view.change(type, match, value);
}
