import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { DateField, TimeField } from '../components/DateTimeFields';
import {
  addDays, addMonths, dayForKey, localToday, longDateLabel, monthLabel, monthWeeks, nearestTimeIndex, parseTime, TIME_OPTIONS,
} from '../lib/date-fields';
import { buildRescheduleRange } from '../lib/reschedule';
import { mount } from './mini-render';

describe('fechas del selector', () => {
  it('escribe la fecha y el mes en claro', () => {
    expect(longDateLabel('2026-12-24')).toBe('jueves, 24 de diciembre de 2026');
    expect(monthLabel('2026-12-24')).toBe('diciembre de 2026');
  });
  it('hoy es el del reloj del dispositivo', () => {
    expect(localToday(new Date(2026, 11, 3, 0, 5))).toBe('2026-12-03');
    expect(localToday(new Date(2026, 11, 3, 23, 55))).toBe('2026-12-03');
  });
  it('la semana empieza en lunes y cada mes tiene todos sus días una vez', () => {
    expect(monthWeeks('2026-12-24')[0]).toEqual([null, '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06']);
    // Meses de los cambios de hora y febrero bisiesto.
    for (const [month, days] of [['2027-03', 31], ['2027-10', 31], ['2028-02', 29], ['2027-02', 28]] as const) {
      const all = monthWeeks(`${month}-15`).flat().filter(Boolean);
      expect(all).toEqual(Array.from({ length: days }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`));
    }
  });
  it('suma días y meses sin saltarse los cambios de hora ni los fines de mes', () => {
    expect(addDays('2027-03-27', 2)).toBe('2027-03-29');
    expect(addDays('2027-10-31', 1)).toBe('2027-11-01');
    expect(addMonths('2027-01-31', 1)).toBe('2027-02-28');
    expect(addMonths('2026-12-24', 1)).toBe('2027-01-24');
    expect(addMonths('2027-01-31', -2)).toBe('2026-11-30');
  });
  it('teclado: flechas, principio y final de semana, mes y año', () => {
    const from = '2026-12-24'; // jueves
    const go = (key: string, shift = false) => dayForKey(key, from, shift);
    expect([go('ArrowLeft'), go('ArrowRight'), go('ArrowUp'), go('ArrowDown')]).toEqual(['2026-12-23', '2026-12-25', '2026-12-17', '2026-12-31']);
    expect([go('Home'), go('End'), go('PageDown'), go('PageUp', true)]).toEqual(['2026-12-21', '2026-12-27', '2027-01-24', '2025-12-24']);
    expect(go('a')).toBeNull();
  });
});

describe('hora escrita a mano', () => {
  it('acepta cualquier minuto y varias formas de escribirlo', () => {
    for (const text of ['11:25', '11.25', '11h25', '11 25', '1125', ' 11:25 ']) expect(parseTime(text)).toBe('11:25');
    expect([parseTime('9'), parseTime('925'), parseTime('0:05'), parseTime('23:59'), parseTime('9h')]).toEqual(['09:00', '09:25', '00:05', '23:59', '09:00']);
    for (const text of ['', '24:00', '11:60', '11:', '11:2', 'once', '99']) expect(parseTime(text)).toBeNull();
  });
  it('lo que puede ser otra hora a medio escribir no se adivina', () => {
    for (const text of ['0', '1', '2', '100', '112', '123', '200']) expect(parseTime(text)).toBeNull();
    expect(['9', '925', '1125', '11:25', '1:12', '1h', '0:05'].map(parseTime)).toEqual(['09:00', '09:25', '11:25', '11:25', '01:12', '01:00', '00:05']);
  });
  it('un texto pegado que no es una hora de 24 h se rechaza entero', () => {
    for (const text of ['9:30 PM', '9:30PM', '09:30:00']) expect(parseTime(text)).toBeNull();
  });
  it('la lista va cada 15 minutos', () => {
    expect(TIME_OPTIONS).toHaveLength(96);
    expect(TIME_OPTIONS.slice(0, 5)).toEqual(['00:00', '00:15', '00:30', '00:45', '01:00']);
    expect(TIME_OPTIONS[nearestTimeIndex('11:25')]).toBe('11:15');
  });
});

describe('mismo instante que antes en los cambios de hora', () => {
  const current = { startsAt: '2027-01-01T10:00:00.000Z', endsAt: '2027-01-01T10:50:00.000Z' };
  const start = (date: string, time: string) => {
    const built = buildRescheduleRange({ date, time, duration: 50 }, current, new Date('2027-01-01T00:00:00Z'), 'Europe/Madrid');
    return 'range' in built ? built.range.startsAt : built.error;
  };
  it('víspera y día del cambio, en marzo y en octubre', () => {
    expect(start('2027-03-27', parseTime('1125')!)).toBe('2027-03-27T10:25:00.000Z');
    expect(start(addDays('2027-03-27', 1), '11:25')).toBe('2027-03-28T09:25:00.000Z');
    expect(start('2027-10-30', '11:25')).toBe('2027-10-30T09:25:00.000Z');
    expect(start(addDays('2027-10-30', 1), '11:25')).toBe('2027-10-31T10:25:00.000Z');
  });
});

describe('componentes', () => {
  const globals = globalThis as any;
  const saved = { window: globals.window };
  beforeEach(() => {
    globals.window = { innerWidth: 1440, innerHeight: 900, matchMedia: () => ({ matches: false }), addEventListener: () => undefined, removeEventListener: () => undefined };
  });
  afterEach(() => { globals.window = saved.window; });
  const key = (name: string) => ({ key: name, shiftKey: false, preventDefault: jest.fn(), stopPropagation: jest.fn() });

  it('fecha: abre en el mes elegido, cambia de mes y devuelve AAAA-MM-DD', async () => {
    const onChange = jest.fn();
    const view = mount(<DateField label="Fecha" value="2026-12-24" today="2026-12-23" onChange={onChange} />);
    expect(view.text()).toContain('jueves, 24 de diciembre de 2026');
    view.find('button').props.onClick();
    await view.settle();
    expect(view.find('button', (p) => p['data-day'] === '2026-12-23').props['aria-current']).toBe('date');
    expect(view.find('button', (p) => p['data-day'] === '2026-12-24').props['aria-label']).toBe('jueves, 24 de diciembre de 2026, elegido');
    view.find('button', (p) => p['aria-label'] === 'Mes siguiente').props.onClick();
    await view.settle();
    expect(view.text()).toContain('enero de 2027');
    view.find('button', (p) => p['data-day'] === '2027-01-05').props.onClick();
    expect(onChange).toHaveBeenCalledWith('2027-01-05');
  });

  it('fecha: respeta mínimo y máximo si se indican', async () => {
    const onChange = jest.fn();
    const view = mount(<DateField label="Fecha" value="2026-12-24" min="2026-12-20" onChange={onChange} />);
    view.find('button').props.onClick();
    await view.settle();
    const early = view.find('button', (p) => p['data-day'] === '2026-12-19');
    expect(early.props['aria-disabled']).toBe(true);
    early.props.onClick();
    expect(onChange).not.toHaveBeenCalled();
  });

  it('hora: 11:25 no se pierde, ni con Intro ni con la lista abierta', async () => {
    const onChange = jest.fn();
    const view = mount(<TimeField label="Hora" value="10:00" onChange={onChange} />);
    view.change('input', () => true, '1125');
    expect(onChange).toHaveBeenLastCalledWith('11:25');
    const enter = key('Enter');
    view.find('input').props.onKeyDown(enter);
    await view.settle();
    expect(view.find('input').props.value).toBe('11:25');
    // Este Intro solo confirma la hora: no envía el formulario.
    expect(enter.preventDefault).toHaveBeenCalled();
  });

  it('hora: con las flechas se elige de la lista y Esc la cierra sin cambiar nada', async () => {
    const onChange = jest.fn();
    const view = mount(<TimeField label="Hora" value="11:25" onChange={onChange} />);
    const press = async (name: string) => { const event = key(name); view.find('input').props.onKeyDown(event); await view.settle(); return event; };
    await press('ArrowDown');
    expect(view.find('input').props['aria-expanded']).toBe(true);
    const escape = await press('Escape');
    expect(escape.stopPropagation).toHaveBeenCalled();
    expect(onChange).not.toHaveBeenCalled();
    await press('ArrowDown');
    await press('ArrowDown');
    await press('Enter');
    expect(onChange).toHaveBeenCalledWith('11:30');
  });

  describe('hora completada por nosotros y envío del formulario', () => {
    const form = {};
    const onHeld = jest.fn();
    let listeners: Record<string, ((event: any) => void)[]>;
    let view: ReturnType<typeof mount>;
    beforeEach(() => {
      onHeld.mockClear();
      listeners = {};
      globals.window.addEventListener = (type: string, run: (event: any) => void) => { (listeners[type] ??= []).push(run); };
      globals.window.removeEventListener = (type: string, run: (event: any) => void) => { listeners[type] = (listeners[type] ?? []).filter((item) => item !== run); };
    });
    const fire = (type: string, event: any = {}) => [...(listeners[type] ?? [])].forEach((run) => run(event));
    /** Activa el botón de enviar; devuelve true si el envío se para. `clicks: null` = envío sin clic. */
    const send = async (clicks: number | null = 1, target: unknown = form) => {
      if (clicks !== null) fire('click', { detail: clicks });
      const event = { target, preventDefault: jest.fn(), stopPropagation: jest.fn() };
      fire('submit', event);
      await view.settle();
      return event.preventDefault.mock.calls.length > 0;
    };
    const write = async (text: string) => {
      view = mount(<TimeField label="Hora" value="10:00" onChange={() => undefined} onHeld={onHeld} />, (type) => (type === 'input' ? { form, setCustomValidity: () => undefined } : undefined));
      view.change('input', () => true, text);
      await view.settle();
    };
    const leave = async () => {
      view.find('div', (p) => p.className === 'df-time').props.onBlur({ currentTarget: { contains: () => false }, relatedTarget: null });
      await view.settle();
    };
    const press = async () => { fire('pointerdown'); await leave(); };

    it.each([['11', '11:00'], ['9', '09:00'], ['9h', '09:00']])('«%s»: la pulsación que la completa no envía y lo dice; la siguiente sí', async (text, full) => {
      await write(text);
      await press();
      expect(view.find('input').props.value).toBe(full);
      expect(await send()).toBe(true);
      expect(onHeld).toHaveBeenLastCalledWith(full);
      expect(view.text()).toContain('Completada');
      fire('pointerdown');
      expect(await send()).toBe(false);
      expect(onHeld).toHaveBeenLastCalledWith('');
    });
    it.each([[1], [0], [null]])('sin que el campo pierda el foco también se para una vez (clic %s)', async (clicks) => {
      await write('11');
      expect(await send(clicks)).toBe(true);
      expect(view.find('input').props.value).toBe('11:00');
      expect(await send(clicks)).toBe(false);
    });
    it('con lector de pantalla o control por voz (sin puntero ni tecla) la segunda activación envía', async () => {
      await write('11');
      await leave();
      expect(await send(0)).toBe(true);
      expect(await send(0)).toBe(false);
    });
    it('el segundo clic de un doble clic no envía; el siguiente sí', async () => {
      await write('11');
      await press();
      expect(await send(1)).toBe(true);
      fire('pointerdown');
      expect(await send(2)).toBe(true);
      fire('pointerdown');
      expect(await send(1)).toBe(false);
    });
    it('volver al campo sin cambiar nada no quita el aviso ni vuelve a parar el envío', async () => {
      await write('11');
      await press();
      await send();
      await press();
      expect(view.text()).toContain('Completada');
      expect(await send()).toBe(false);
    });
    it.each([['11:25'], ['1125'], ['925']])('«%s» ya lleva minutos: se envía a la primera', async (text) => {
      await write(text);
      await press();
      expect(await send()).toBe(false);
    });
    it('no para otros formularios, ni el envío tras salir con el teclado', async () => {
      await write('11');
      expect(await send(1, {})).toBe(false);
      await leave();
      fire('keydown');
      expect(await send(0)).toBe(false);
    });
  });

  it('hora: si lo escrito no es una hora, lo dice y no manda ninguna', async () => {
    const onChange = jest.fn();
    const view = mount(<TimeField label="Hora" value="10:00" onChange={onChange} />);
    view.change('input', () => true, '25:00');
    view.find('input').props.onKeyDown(key('Enter'));
    await view.settle();
    expect(onChange).toHaveBeenLastCalledWith('');
    expect(view.text()).toContain('Escribe la hora en formato de 24 horas');
    expect(view.text()).toContain('No es válida. Ej.: 11:25');
    expect(view.find('input').props['aria-invalid']).toBe(true);
  });
});
