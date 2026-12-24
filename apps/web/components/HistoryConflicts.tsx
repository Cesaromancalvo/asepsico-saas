'use client';
import { useEffect, useRef } from 'react';
import type { HistoryField } from '@/lib/clinical-history';
import { HISTORY_FIELD_LABELS, type HistoryConflict, type HistoryConflicts as Conflicts } from '@/lib/clinical-history-merge';

const OPTIONS = [['mine', 'Lo que has escrito tú'], ['theirs', 'Lo que hay guardado ahora'], ['edited', 'Tu texto nuevo']] as const;

/** Campos cambiados aquí y en la versión guardada: se ven las dos y elige el profesional. */
export default function HistoryConflicts({ conflicts, onChoose }: { conflicts: Conflicts; onChoose: (field: HistoryField, choice: NonNullable<HistoryConflict['choice']>) => void }) {
  const heading = useRef<HTMLHeadingElement>(null);
  const fields = Object.keys(conflicts) as HistoryField[];
  useEffect(() => { heading.current?.focus(); }, []);
  return (
    <section className="patient-record-card history-conflicts" aria-labelledby="history-conflicts-title">
      <h3 id="history-conflicts-title" ref={heading} tabIndex={-1}>{fields.length === 1 ? 'Hay un campo con dos versiones' : `Hay ${fields.length} campos con dos versiones`}</h3>
      <p>Se han cambiado aquí y también en la versión guardada. Elige cuál se queda; si quieres juntarlas, elige una y complétala en su casilla. No se guarda nada hasta que pulses «Guardar».</p>
      {fields.map((field) => {
        const conflict = conflicts[field]!;
        return (
          <fieldset key={field}>
            <legend>{HISTORY_FIELD_LABELS[field]}</legend>
            <div className="history-conflict-options">
              {OPTIONS.filter(([key]) => conflict[key] !== undefined).map(([key, label]) => (
                <label key={key}>
                  <span className="history-conflict-name"><input type="radio" name={`conflict-${field}`} checked={conflict.choice === key} onChange={() => onChoose(field, key)} />{label}</span>
                  <span className="history-conflict-text">{conflict[key]?.trim() ? conflict[key] : <em>Vacío</em>}</span>
                </label>
              ))}
            </div>
          </fieldset>
        );
      })}
    </section>
  );
}
