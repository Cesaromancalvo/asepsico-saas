'use client';

import { KeyboardEvent, MouseEvent, ReactNode, RefObject, useEffect, useId, useRef, useState } from 'react';
import Icon from './Icon';
import {
  dayForKey, addMonths, lacksMinutes, longDateLabel, localToday, monthLabel, monthWeeks, nearestTimeIndex, parseTime, TIME_OPTIONS,
} from '@/lib/date-fields';

/*
 * Selectores propios de fecha y de hora. Sustituyen a los nativos (en Safari son diminutos) y usan sus
 * mismos valores: «AAAA-MM-DD» y «HH:MM». No saben de zonas horarias.
 */

const WEEKDAYS = [['L', 'lunes'], ['M', 'martes'], ['X', 'miércoles'], ['J', 'jueves'], ['V', 'viernes'], ['S', 'sábado'], ['D', 'domingo']];
const GAP = 6;
const EDGE = 8;
/** Por debajo de este ancho el calendario sale pegado al borde inferior (lo coloca el CSS). */
const SHEET = '(max-width: 640px)';

type CommonProps = {
  label: string;
  value: string;
  onChange: (value: string) => void;
  name?: string;
  invalid?: boolean;
  /** Id del mensaje de error del formulario, si es de este campo. */
  describedBy?: string;
  hint?: ReactNode;
};

type DateFieldProps = CommonProps & {
  /** Hoy, si no es el de este dispositivo (p. ej. el de la zona horaria de la consulta). */
  today?: string;
  /** Mes que se abre cuando todavía no hay fecha. */
  openAt?: string;
  min?: string;
  max?: string;
  buttonRef?: RefObject<HTMLButtonElement | null>;
};

export function DateField({ label, value, onChange, name, invalid, describedBy, hint, today: todayProp, openAt, min, max, buttonRef }: DateFieldProps) {
  const id = useId();
  const ownRef = useRef<HTMLButtonElement>(null);
  const button = buttonRef ?? ownRef;
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  /** Día con el foco dentro del calendario; decide también el mes que se ve. */
  const [day, setDay] = useState('');
  const moveFocus = useRef(false);
  const today = todayProp ?? localToday();
  const out = (key: string) => Boolean((min && key < min) || (max && key > max));

  function show() {
    setDay(value || openAt || today);
    moveFocus.current = true;
    setOpen(true);
  }
  function close() { dialog.current?.close(); }
  function closed() {
    setOpen(false);
    button.current?.focus();
  }
  function choose(key: string) {
    if (out(key)) return;
    onChange(key);
    close();
  }
  function go(key: string, focus: boolean) {
    moveFocus.current = focus;
    setDay(key);
  }

  useEffect(() => {
    const panel = dialog.current;
    if (!open || !panel) return;
    if (!panel.open) panel.showModal();
    const place = () => {
      if (window.matchMedia(SHEET).matches) { panel.style.left = ''; panel.style.top = ''; return; }
      const anchor = button.current?.getBoundingClientRect();
      if (!anchor) return;
      const below = anchor.bottom + GAP;
      const above = anchor.top - GAP - panel.offsetHeight;
      const lowest = window.innerHeight - panel.offsetHeight - EDGE;
      const top = below <= lowest ? below : above >= EDGE ? above : Math.max(EDGE, lowest);
      panel.style.top = `${top}px`;
      panel.style.left = `${Math.max(EDGE, Math.min(anchor.left, window.innerWidth - panel.offsetWidth - EDGE))}px`;
    };
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => { window.removeEventListener('resize', place); window.removeEventListener('scroll', place, true); };
  }, [open, button]);

  useEffect(() => {
    if (!open || !moveFocus.current) return;
    moveFocus.current = false;
    dialog.current?.querySelector<HTMLButtonElement>(`[data-day="${day}"]`)?.focus();
  }, [open, day]);

  function onGridKey(event: KeyboardEvent) {
    const next = dayForKey(event.key, day, event.shiftKey);
    if (!next) return;
    event.preventDefault();
    go(next, true);
  }
  /** Pulsar fuera del calendario lo cierra sin cambiar nada. */
  function onBackdrop(event: MouseEvent<HTMLDialogElement>) {
    if (event.target !== event.currentTarget) return;
    const box = event.currentTarget.getBoundingClientRect();
    if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) close();
  }

  return (
    <div className="df-field">
      <span id={`${id}-label`} className="df-label">{label}</span>
      <button
        ref={button}
        type="button"
        data-field={name}
        className={`df-control df-date${invalid ? ' is-invalid' : ''}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-labelledby={`${id}-label ${id}-value`}
        aria-describedby={[describedBy, hint ? `${id}-hint` : ''].filter(Boolean).join(' ') || undefined}
        onClick={show}
        onKeyDown={(event) => { if (event.key === 'ArrowDown') { event.preventDefault(); show(); } }}
      >
        <span id={`${id}-value`} className={value ? 'df-value' : 'df-value is-empty'}>{value ? longDateLabel(value) : 'Elige una fecha'}</span>
        <Icon name="calendar" size={20} />
      </button>
      {hint && <small id={`${id}-hint`}>{hint}</small>}

      {open && (
        <dialog ref={dialog} className="df-panel" aria-labelledby={`${id}-label ${id}-month`} onClose={closed} onClick={onBackdrop}>
          <div className="df-head">
            <button type="button" className="df-icon" aria-label="Mes anterior" onClick={() => go(addMonths(day, -1), false)}><Icon name="chevronLeft" size={22} /></button>
            <p id={`${id}-month`} className="df-month" aria-live="polite">{monthLabel(day)}</p>
            <button type="button" className="df-icon" aria-label="Mes siguiente" onClick={() => go(addMonths(day, 1), false)}><Icon name="chevronRight" size={22} /></button>
          </div>
          <table role="grid" className="df-grid" aria-labelledby={`${id}-month`} onKeyDown={onGridKey}>
            <thead><tr>{WEEKDAYS.map(([short, long]) => <th key={long} scope="col" abbr={long}><span aria-hidden="true">{short}</span><span className="sr-only">{long}</span></th>)}</tr></thead>
            <tbody>
              {monthWeeks(day).map((week, row) => (
                <tr key={row}>
                  {week.map((key, column) => (key ? (
                    <td key={key} role="gridcell" aria-selected={key === value}>
                      <button
                        type="button"
                        data-day={key}
                        className={`df-day${key === value ? ' is-selected' : ''}${key === today ? ' is-today' : ''}`}
                        tabIndex={key === day ? 0 : -1}
                        aria-current={key === today ? 'date' : undefined}
                        aria-disabled={out(key) || undefined}
                        aria-label={`${longDateLabel(key)}${key === today ? ', hoy' : ''}${key === value ? ', elegido' : ''}`}
                        onClick={() => choose(key)}
                      >
                        {Number(key.slice(8))}
                      </button>
                    </td>
                  ) : <td key={`${row}-${column}`} />))}
                </tr>
              ))}
            </tbody>
          </table>
          <div className="df-foot">
            <button type="button" className="df-text" onClick={() => go(today, true)}>Hoy</button>
            <button type="button" className="df-text" onClick={close}>Cerrar</button>
          </div>
        </dialog>
      )}
    </div>
  );
}

type TimeFieldProps = CommonProps & {
  inputRef?: RefObject<HTMLInputElement | null>;
  /** Hora que hemos completado al parar un envío; '' cuando deja de hacer falta el aviso. */
  onHeld?: (time: string) => void;
};

const BAD_TIME = 'Escribe la hora en formato de 24 horas, por ejemplo 11:25.';

/**
 * Aviso junto al botón cuando un envío se ha parado para enseñar la hora completada. Va dentro de
 * `.agenda-form-actions` y no ocupa sitio: el botón no se mueve bajo el dedo.
 */
export function HeldTimeNotice({ time }: { time: string }) {
  return <p role="status" className="df-notice">{time && <span>{`Hora completada: ${time}. Si es correcta, vuelve a pulsar el botón.`}</span>}</p>;
}

/**
 * Decide, en el momento de enviar, si hay que parar para enseñar una hora que hemos completado nosotros
 * («11» → 11:00). Se para si el campo sigue a medias o si se completó con la misma pulsación que envía.
 * La siguiente activación siempre cuenta, venga de donde venga; el segundo clic de un doble clic, no.
 */
function useSubmitHold(input: RefObject<HTMLInputElement | null>, pending: () => boolean, onHold: () => void, onPass: () => void) {
  const unseen = useRef(false);
  const latest = useRef({ pending, onHold, onPass });
  latest.current = { pending, onHold, onPass };
  useEffect(() => {
    if (typeof window === 'undefined') return;
    let held = false;
    let clicks = 0;
    const onPress = () => { unseen.current = false; };
    const onKeyDown = () => { unseen.current = false; held = false; clicks = 0; };
    const onClick = (event: globalThis.MouseEvent) => { clicks = event.detail; if (clicks < 2) held = false; };
    const onSubmit = (event: Event) => {
      const form = input.current?.form;
      if (!form || event.target !== form) return;
      const again = held && clicks >= 2;
      const stop = again || unseen.current || latest.current.pending();
      unseen.current = false;
      clicks = 0;
      if (!stop) { latest.current.onPass(); return; }
      event.preventDefault();
      event.stopPropagation();
      held = true;
      if (!again) latest.current.onHold();
    };
    window.addEventListener('pointerdown', onPress, true);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('click', onClick, true);
    window.addEventListener('submit', onSubmit, true);
    return () => {
      window.removeEventListener('pointerdown', onPress, true);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('click', onClick, true);
      window.removeEventListener('submit', onSubmit, true);
    };
  }, [input]);
  /** El campo se ha completado al salir: aún no se ha visto. */
  return () => { unseen.current = true; };
}

/**
 * Hora en 24 h: se escribe cualquier minuto o se elige de la lista, cada 15. Con el dedo, tocar el campo
 * abre el teclado y el reloj abre la lista, para que uno no tape a la otra.
 */
export function TimeField({ label, value, onChange, name, invalid, describedBy, hint, inputRef, onHeld }: TimeFieldProps) {
  const id = useId();
  const ownRef = useRef<HTMLInputElement>(null);
  const input = inputRef ?? ownRef;
  const toggle = useRef<HTMLButtonElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const pointer = useRef('');
  const [text, setText] = useState(value);
  const [bad, setBad] = useState(false);
  /** El envío se ha parado porque los minutos los hemos puesto nosotros. */
  const [completed, setCompleted] = useState(false);
  /** Cerrada, abierta desde el campo (el foco sigue en él) o desde el reloj (el foco pasa a la lista). */
  const [open, setOpen] = useState<false | 'input' | 'list'>(false);
  /** Opción marcada con las flechas. Sin marcar, Intro respeta lo escrito. */
  const [active, setActive] = useState<number | null>(null);

  const markUnseen = useSubmitHold(
    input,
    () => parseTime(text) !== null && lacksMinutes(text),
    () => { const time = parseTime(text); if (!time) return; commit(time); hide(); setCompleted(true); onHeld?.(time); },
    clearCompleted,
  );
  useEffect(() => () => onHeld?.(''), []);

  // El valor puede cambiar desde fuera; lo que se está escribiendo no se toca.
  useEffect(() => { if (value) setText((current) => (parseTime(current) === value ? current : value)); }, [value]);
  useEffect(() => { input.current?.setCustomValidity?.(text && !parseTime(text) ? BAD_TIME : ''); }, [text, input]);

  useEffect(() => {
    const panel = list.current;
    if (!open || !panel) return;
    const place = () => {
      const anchor = box.current?.getBoundingClientRect();
      if (!anchor) return;
      // Con el teclado del móvil abierto, solo cuenta la parte de pantalla que se ve; abajo está el menú fijo.
      const view = window.visualViewport;
      const top = view?.offsetTop ?? 0;
      const bottom = top + (view?.height ?? window.innerHeight) - (window.matchMedia('(max-width: 700px)').matches ? 84 : 0);
      const below = bottom - anchor.bottom - GAP - EDGE;
      const above = anchor.top - top - GAP - EDGE;
      const up = below < 200 && above > below;
      const height = Math.max(96, Math.min(308, up ? above : below));
      panel.style.maxHeight = `${height}px`;
      panel.style.width = `${anchor.width}px`;
      panel.style.left = `${anchor.left}px`;
      panel.style.top = `${up ? anchor.top - GAP - Math.min(height, panel.scrollHeight) : anchor.bottom + GAP}px`;
    };
    place();
    const option = panel.children[nearestTimeIndex(value)] as HTMLElement | undefined;
    if (option) panel.scrollTop = option.offsetTop - (panel.clientHeight - option.offsetHeight) / 2;
    if (open === 'list') panel.focus({ preventScroll: true });
    const onScroll = (event: Event) => { if (event.target !== panel) place(); };
    window.addEventListener('resize', place);
    window.addEventListener('scroll', onScroll, true);
    window.visualViewport?.addEventListener('resize', place);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', onScroll, true);
      window.visualViewport?.removeEventListener('resize', place);
    };
    // Solo al abrir: elegir con las flechas no recoloca la lista.
  }, [open]);

  useEffect(() => {
    const panel = list.current;
    const option = active === null ? null : (panel?.children[active] as HTMLElement | undefined);
    if (!panel || !option) return;
    if (option.offsetTop < panel.scrollTop) panel.scrollTop = option.offsetTop;
    else if (option.offsetTop + option.offsetHeight > panel.scrollTop + panel.clientHeight) panel.scrollTop = option.offsetTop + option.offsetHeight - panel.clientHeight;
  }, [active, open]);

  function show(from: 'input' | 'list', mark: boolean) {
    setActive(mark ? nearestTimeIndex(text) : null);
    setOpen(from);
  }
  function hide() {
    if (open === 'list') toggle.current?.focus();
    setOpen(false);
    setActive(null);
  }
  function clearCompleted() {
    if (!completed) return;
    setCompleted(false);
    onHeld?.('');
  }
  function commit(time: string) {
    if (time !== text) clearCompleted();
    setText(time);
    setBad(false);
    if (time !== value) onChange(time);
  }
  function type(next: string) {
    setText(next);
    setActive(null);
    setBad(false);
    clearCompleted();
    onChange(parseTime(next) ?? '');
  }
  function leave() {
    const time = parseTime(text);
    if (time) commit(time);
    else setBad(text.trim() !== '');
  }

  function blurred() {
    setOpen(false);
    setActive(null);
    if (parseTime(text) && lacksMinutes(text)) markUnseen();
    leave();
  }

  function onKey(event: KeyboardEvent) {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || (open && (event.key === 'PageDown' || event.key === 'PageUp'))) {
      event.preventDefault();
      if (!open) { show('input', true); return; }
      const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : event.key === 'PageDown' ? 4 : -4;
      const last = TIME_OPTIONS.length - 1;
      setActive(active === null ? nearestTimeIndex(text) : Math.max(0, Math.min(last, active + step)));
    } else if (open && event.key === 'Escape') {
      // Solo se cierra la lista, no la ventana en la que pueda estar el campo.
      event.preventDefault();
      event.stopPropagation();
      hide();
    } else if (event.key === 'Enter' || (open === 'list' && event.key === ' ')) {
      if (open && active !== null) {
        event.preventDefault();
        commit(TIME_OPTIONS[active]);
        hide();
      } else if (open || text !== value) {
        // Primero se da por buena la hora escrita (y se ve cómo queda); el siguiente Intro envía el formulario.
        event.preventDefault();
        leave();
        hide();
      }
    } else if (open && event.key === 'Tab') {
      hide();
    }
  }

  const optionId = (index: number) => `${id}-option-${index}`;
  const activeId = open && active !== null ? optionId(active) : undefined;

  return (
    <div className="df-field">
      {/* El aviso comparte línea con la etiqueta: aparecer al salir del campo no mueve los botones. */}
      <div className="df-head-line">
        <label className="df-label" htmlFor={`${id}-input`} id={`${id}-label`}>{label}</label>
        {bad && <span className="df-tag is-bad" aria-hidden="true">No es válida. Ej.: 11:25</span>}
        {completed && <span className="df-tag" aria-hidden="true">Completada</span>}
      </div>
      <div
        ref={box}
        className="df-time"
        onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) blurred(); }}
      >
        <input
          ref={input}
          id={`${id}-input`}
          name={name}
          type="text"
          role="combobox"
          inputMode="numeric"
          autoComplete="off"
          maxLength={8}
          required
          placeholder="hh:mm"
          value={text}
          onChange={(event) => type(event.target.value)}
          onKeyDown={onKey}
          onPointerDown={(event) => { pointer.current = event.pointerType; }}
          onClick={() => { if (pointer.current === 'mouse' && !open) show('input', false); }}
          aria-expanded={Boolean(open)}
          aria-controls={open ? `${id}-list` : undefined}
          aria-haspopup="listbox"
          aria-autocomplete="none"
          aria-activedescendant={open === 'input' ? activeId : undefined}
          aria-invalid={invalid || bad || undefined}
          aria-describedby={[describedBy, bad ? `${id}-bad` : '', hint ? `${id}-hint` : '', `${id}-help`].filter(Boolean).join(' ')}
        />
        <button
          ref={toggle}
          type="button"
          className="df-icon df-clock"
          tabIndex={-1}
          aria-label={`Ver la lista de horas: ${label}`}
          aria-expanded={Boolean(open)}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => (open ? hide() : show('list', true))}
        >
          <Icon name="clock" size={20} />
        </button>
        {open && (
          <ul ref={list} id={`${id}-list`} role="listbox" tabIndex={-1} className="df-times" aria-labelledby={`${id}-label`} aria-activedescendant={open === 'list' ? activeId : undefined} onKeyDown={onKey}>
            {TIME_OPTIONS.map((time, index) => (
              <li
                key={time}
                id={optionId(index)}
                role="option"
                aria-selected={time === value}
                className={`${time === value ? 'is-selected' : ''}${index === active ? ' is-active' : ''}`}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => { commit(time); hide(); }}
              >
                {time}
              </li>
            ))}
          </ul>
        )}
      </div>
      <span id={`${id}-help`} className="sr-only">Formato de 24 horas. Escribe la hora o pulsa la flecha abajo para elegirla de una lista.</span>
      {bad && <span id={`${id}-bad`} className="sr-only" role="alert">{BAD_TIME}</span>}
      {hint && <small id={`${id}-hint`}>{hint}</small>}
    </div>
  );
}
