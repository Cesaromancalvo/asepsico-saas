import { afterEach, beforeEach, expect, it, jest } from '@jest/globals';
import * as React from 'react';

/* Al entrar en una pantalla se empieza arriba; con «Atrás» manda la posición del navegador. */

let mockPath = '/patients';
jest.mock('next/navigation', () => ({ usePathname: () => mockPath }));

const g = globalThis as any;
const saved = g.window;
const scrollTo = jest.fn();
let onPop: () => void;
let view: { update: (next: React.ReactElement) => void };
let element: () => React.ReactElement;

beforeEach(() => {
  mockPath = '/patients';
  scrollTo.mockClear();
  g.window = { location: { pathname: '/patients/', hash: '' }, scrollTo, addEventListener: (_t: string, fn: () => void) => { onPop = fn; }, removeEventListener: () => undefined };
  jest.isolateModules(() => {
    jest.doMock('react', () => ({ ...(jest.requireActual('react') as object), useLayoutEffect: React.useEffect, useEffect: React.useEffect, useRef: React.useRef }));
    const ScrollToTop = require('../components/ScrollToTop').default;
    element = () => <ScrollToTop />;
  });
  view = require('./mini-render').mount(element());
});
afterEach(() => { g.window = saved; });

const go = (path: string, { pop = false, hash = '' } = {}) => {
  g.window.location = { pathname: `${path}/`.replace('//', '/'), hash };
  if (pop) onPop();
  mockPath = path;
  view.update(element());
};

it('sube al entrar en otra pantalla, no al cargar la primera', () => {
  expect(scrollTo).not.toHaveBeenCalled();
  go('/');
  expect(scrollTo).toHaveBeenCalledWith(0, 0);
});

it('con «Atrás» no toca la posición, y la siguiente entrada vuelve a subir', () => {
  go('/patients/view', { pop: true });
  expect(scrollTo).not.toHaveBeenCalled();
  go('/');
  expect(scrollTo).toHaveBeenCalledTimes(1);
});

it('un «Atrás» dentro de la misma pantalla no confunde la navegación siguiente', () => {
  onPop();
  go('/');
  expect(scrollTo).toHaveBeenCalledTimes(1);
});

it('respeta los enlaces a un apartado (#)', () => {
  go('/legal', { hash: '#privacidad' });
  expect(scrollTo).not.toHaveBeenCalled();
});
