'use client';

import { type ChangeEvent, type TextareaHTMLAttributes, useEffect, useId, useRef, useState } from 'react';
import { textLength } from '@/lib/text-length';

type Props = Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'maxLength'> & { limit: number };

const number = new Intl.NumberFormat('es-ES', { useGrouping: 'always' } as Intl.NumberFormatOptions);

/**
 * Cuadro de texto con contador, para textos con tope en la API. No lleva `maxLength`: el navegador cortaría
 * sin avisar lo que se pega de más. Se puede escribir por encima del tope, se dice cuánto sobra y el
 * formulario no se envía hasta acortarlo. Va dentro de su <label>.
 */
export default function LimitedTextarea({ limit, onChange, ...props }: Props) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const id = useId();
  const [typed, setTyped] = useState(() => String(props.defaultValue ?? ''));
  const length = textLength(props.value === undefined ? typed : String(props.value));
  const extra = length - limit;
  const over = extra > 0;

  useEffect(() => {
    ref.current?.setCustomValidity?.(over ? `Este texto se pasa del límite de ${number.format(limit)} caracteres. Acórtalo para poder guardar.` : '');
  }, [over, limit]);

  return (
    <>
      <textarea
        {...props}
        ref={ref}
        onChange={(event: ChangeEvent<HTMLTextAreaElement>) => { setTyped(event.target.value); onChange?.(event); }}
        aria-invalid={over ? true : undefined}
        aria-describedby={`${id}-count`}
      />
      {/* aria-hidden: está dentro del <label> y no debe formar parte del nombre del campo; se lee como descripción. */}
      <small id={`${id}-count`} aria-hidden={true} className={`text-count${over ? ' is-over' : length >= limit * 0.9 ? ' is-near' : ''}`}>
        {number.format(length)} de {number.format(limit)} caracteres{over ? `. Sobran ${number.format(extra)}: acórtalo para poder guardar.` : ''}
      </small>
      <span className="bk-sr" role="status">{over ? `Has superado el límite de ${number.format(limit)} caracteres.` : ''}</span>
    </>
  );
}
