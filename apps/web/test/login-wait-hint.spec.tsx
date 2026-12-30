import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { mount } from './mini-render';

jest.mock('next/navigation', () => ({ useRouter: () => ({ push: () => undefined, replace: () => undefined }) }));

import LoginPage from '../app/login/page';
import PortalLoginPage from '../app/portal/login/page';

/* El aviso es fijo: igual antes y después de fallar, para no dar pistas de si la cuenta existe. */
const TEXT = 'Si has fallado varias veces, espera 15 minutos y vuelve a probar.';
const g = globalThis as any;
const real = { window: g.window, fetch: g.fetch, FormData: g.FormData, HTMLInputElement: g.HTMLInputElement };


beforeEach(() => {
  g.FormData = class { get(name: string) { return name === 'email' ? 'ana@example.test' : 'ficticia-1234'; } };
  g.HTMLInputElement = class {};
  g.window = { location: { search: '', pathname: '/login' }, history: { replaceState: () => undefined }, setTimeout, clearTimeout };
  g.fetch = jest.fn(async () => new Response(JSON.stringify({ message: 'Credenciales no válidas' }), { status: 401 }));
});
afterEach(() => { Object.assign(g, real); });

describe.each([['personal', LoginPage], ['portal del paciente', PortalLoginPage]])('inicio de sesión: %s', (_name, Page) => {
  it('muestra el aviso desde el principio, sin anunciarlo como alerta, y describe el botón', async () => {
    const view = mount(<Page />);
    await view.settle();
    const hint = view.find('p', (props) => props.className === 'login-wait-hint');
    expect(hint.children).toEqual([TEXT]);
    expect(hint.props.role).toBeUndefined();
    const button = view.find('button');
    expect(button.props['aria-describedby']).toBe(hint.props.id);
    expect(g.fetch).not.toHaveBeenCalled();
  });
});

describe.each([['personal', LoginPage], ['portal del paciente', PortalLoginPage]])('tras un intento fallido: %s', (_name, Page) => {
  async function tryLogin(status: number, message: string) {
    g.fetch = jest.fn(async () => new Response(JSON.stringify({ statusCode: status, message }), { status }));
    const view = mount(<Page />);
    await view.settle();
    await view.find('form').props.onSubmit({ preventDefault: () => undefined, currentTarget: { elements: { namedItem: () => null } } });
    await view.settle();
    expect(g.fetch).toHaveBeenCalled();
    return view.text();
  }

  it('el aviso sigue igual y una sola vez, junto al error de la API', async () => {
    const text = await tryLogin(401, 'Credenciales no válidas');
    expect(text).toContain('Credenciales no válidas');
    expect(text.split(TEXT)).toHaveLength(2);
  });

  it('con el límite de peticiones (429) se explica en español, sin el texto de la API', async () => {
    const text = await tryLogin(429, 'ThrottlerException: Too Many Requests');
    expect(text).toContain('Demasiados intentos seguidos. Espera un minuto y vuelve a probar.');
    expect(text).not.toMatch(/Throttler|Too Many|Demasiadas peticiones/);
    expect(text.split(TEXT)).toHaveLength(2);
  });
});
