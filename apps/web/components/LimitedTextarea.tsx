'use client';

import { type AriaAttributes, type ChangeEvent, type InputHTMLAttributes, type RefObject, type TextareaHTMLAttributes, useEffect, useId, useRef, useState } from 'react';
import { textLength } from '@/lib/text-length';

type Limited<T> = Omit<T, 'maxLength'> & { limit: number };
type FieldProps = { value?: unknown; defaultValue?: unknown; 'aria-describedby'?: string; 'aria-invalid'?: AriaAttributes['aria-invalid'] };

const number = new Intl.NumberFormat('es-ES', { useGrouping: 'always' } as Intl.NumberFormatOptions);

/** Contador, aviso y bloqueo del envío mientras el texto se pase del tope. `quiet`: solo se ve al acercarse. */
function useLimit(ref: RefObject<HTMLTextAreaElement | HTMLInputElement | null>, limit: number, props: FieldProps, quiet = false) {
  const id = `${useId()}-count`;
  const [typed, setTyped] = useState(() => String(props.defaultValue ?? ''));
  const length = textLength(props.value === undefined ? typed : String(props.value));
  const extra = length - limit;
  const over = extra > 0;
  const near = length >= limit * 0.9;

  useEffect(() => {
    ref.current?.setCustomValidity?.(over ? `Este texto se pasa del límite de ${number.format(limit)} caracteres. Acórtalo para poder guardar.` : '');
  }, [ref, over, limit]);
  // `form.reset()` devuelve el texto inicial sin avisar con `onChange`.
  useEffect(() => {
    const form = ref.current?.form;
    const onReset = () => setTyped(ref.current?.defaultValue ?? '');
    form?.addEventListener('reset', onReset);
    return () => form?.removeEventListener('reset', onReset);
  }, [ref]);

  return {
    setTyped,
    field: { 'aria-invalid': over ? true : props['aria-invalid'], 'aria-describedby': [props['aria-describedby'], id].filter(Boolean).join(' ') },
    counter: (
      <>
        {/* aria-hidden: está dentro del <label> y no debe formar parte del nombre del campo; se lee como descripción. */}
        <small id={id} aria-hidden={true} hidden={quiet && !near} className={`text-count${over ? ' is-over' : near ? ' is-near' : ''}`}>
          {number.format(length)} de {number.format(limit)} caracteres{over ? `. Sobran ${number.format(extra)}: acórtalo para poder guardar.` : ''}
        </small>
        <span className="bk-sr" role="status">{over ? `Has superado el límite de ${number.format(limit)} caracteres.` : ''}</span>
      </>
    ),
  };
}

/**
 * Cuadro de texto con contador, para textos con tope en la API. No lleva `maxLength`: el navegador cortaría
 * sin avisar lo que se pega de más. Se puede escribir por encima del tope, se dice cuánto sobra y el
 * formulario no se envía hasta acortarlo. Va dentro de su <label>.
 */
export default function LimitedTextarea({ limit, onChange, ...props }: Limited<TextareaHTMLAttributes<HTMLTextAreaElement>>) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const { setTyped, field, counter } = useLimit(ref, limit, props);
  return <><textarea {...props} {...field} ref={ref} onChange={(event: ChangeEvent<HTMLTextAreaElement>) => { setTyped(event.target.value); onChange?.(event); }} />{counter}</>;
}

/** Lo mismo para textos cortos de una línea (un nombre, una frecuencia): el contador solo sale al acercarse al tope. */
export function LimitedInput({ limit, onChange, ...props }: Limited<InputHTMLAttributes<HTMLInputElement>>) {
  const ref = useRef<HTMLInputElement>(null);
  const { setTyped, field, counter } = useLimit(ref, limit, props, true);
  return <><input {...props} {...field} ref={ref} onChange={(event: ChangeEvent<HTMLInputElement>) => { setTyped(event.target.value); onChange?.(event); }} />{counter}</>;
}
