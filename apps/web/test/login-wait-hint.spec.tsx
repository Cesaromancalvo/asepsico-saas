import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { mount } from './mini-render';

jest.mock('next/navigation', () => ({ useRouter: () => ({ push: () => undefined, replace: () => undefined }) }));

import LoginPage from '../app/login/page';
import PortalLoginPage from '../app/portal/login/page';

/* El aviso es fijo: igual antes y después de fallar, para no dar pistas de si la cuenta existe. */
const TEXT = 'Si has fallado varias veces, espera 15 minutos y vuelve a probar.';
const g = globalThis as any;
const real = { window: g.window, fetch: g.fetch };

beforeEach(() => {
  g.window = { location: { search: '', pathname: '/login' }, history: { replaceState: () => undefined }, setTimeout, clearTimeout };
  g.fetch = jest.fn(async () => new Response(JSON.stringify({ message: 'Credenciales no válidas' }), { status: 401 }));
});
afterEach(() => { g.window = real.window; g.fetch = real.fetch; });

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

it('portal: tras fallar, el aviso sigue igual y una sola vez', async () => {
  const view = mount(<PortalLoginPage />);
  await view.settle();
  const form = view.find('form');
  await form.props.onSubmit({ preventDefault: () => undefined });
  await view.settle();
  expect(view.text()).toContain('Credenciales no válidas');
  expect(view.text().split(TEXT)).toHaveLength(2);
});
