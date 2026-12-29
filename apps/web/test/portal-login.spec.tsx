import { afterEach, expect, it, jest } from '@jest/globals';

/* Entrada al portal del paciente: los fallos se leen en español. */

const mockReplace = jest.fn();
jest.mock('next/navigation', () => ({ useRouter: () => ({ replace: mockReplace }) }));

import PortalLoginPage from '../app/portal/login/page';
import { mount } from './mini-render';

const g = globalThis as any;
const saved = g.fetch;
afterEach(() => { g.fetch = saved; });

it.each([
  ['sin red', async () => { throw new TypeError('Load failed'); }, 'No hay conexión con AsePsico. Comprueba tu conexión y vuelve a intentarlo.'],
  ['demasiados intentos', async () => new Response('{"message":"ThrottlerException: Too Many Requests"}', { status: 429 }), 'Demasiadas peticiones seguidas. Espera un minuto y vuelve a intentarlo.'],
  ['datos incorrectos', async () => new Response('{"message":"Credenciales no válidas"}', { status: 401 }), 'Credenciales no válidas'],
])('%s', async (_name, answer, text) => {
  g.fetch = answer;
  const view = mount(<PortalLoginPage />);
  void view.find('form').props.onSubmit({ preventDefault: () => undefined });
  await view.settle();
  expect(view.text()).toContain(text);
  expect(view.text()).not.toMatch(/Throttler|failed/i);
  expect(mockReplace).not.toHaveBeenCalled();
});
