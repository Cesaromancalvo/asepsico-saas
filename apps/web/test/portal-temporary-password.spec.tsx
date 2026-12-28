import { expect, it, jest } from '@jest/globals';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

/*
 * Con la contraseña temporal, GET /portal/dashboard devuelve SOLO { mustChangePassword: true }. La pantalla
 * tiene que pintar el formulario para cambiarla con eso, sin pedir avisos ni mensajes (la API los rechaza).
 * Entorno node: `useState` guarda el estado entre dos pintados y el efecto de carga se ejecuta a mano.
 */
const effects: Array<() => unknown> = [];
const state: unknown[] = [];
let cursor = 0;
jest.mock('react', () => {
  const actual = jest.requireActual<typeof import('react')>('react');
  return {
    ...actual,
    useState: (init: unknown) => {
      const i = cursor++;
      if (!(i in state)) state[i] = init;
      return [state[i], (next: unknown) => { state[i] = next; }];
    },
    useEffect: (fn: () => unknown) => { effects.push(fn); },
  };
});
jest.mock('next/navigation', () => ({ useRouter: () => ({ replace: () => undefined, push: () => undefined }) }));

it('con la respuesta reducida se ve el cambio de contraseña y no se pide nada más', async () => {
  const calls: string[] = [];
  (globalThis as { window?: unknown }).window = { addEventListener: () => undefined, removeEventListener: () => undefined };
  (globalThis as { fetch?: unknown }).fetch = jest.fn(async (input: unknown) => {
    calls.push(String(input).replace(/^.*\/api\/v1/, ''));
    return new Response(JSON.stringify({ mustChangePassword: true }), { status: 200 });
  });
  const { default: PortalPage } = await import('../app/portal/page');
  const render = () => { cursor = 0; return renderToStaticMarkup(createElement(PortalPage)); };

  expect(render()).toContain('Cargando tu espacio');
  for (const effect of [...effects]) effect();
  await new Promise((resolve) => setTimeout(resolve, 10));

  const html = render();
  expect(html).toContain('Cambia tu contraseña temporal');
  for (const field of ['currentPassword', 'newPassword', 'confirmPassword']) expect(html).toContain(`name="${field}"`);
  expect(html).toContain('Cerrar sesión');
  expect(calls).toEqual(['/portal/dashboard']);
});
