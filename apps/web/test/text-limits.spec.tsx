import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from '@jest/globals';
import LimitedTextarea, { LimitedInput } from '../components/LimitedTextarea';
import { NEW_PATIENT_REASON_LIMIT, NEW_SESSION_NOTE_LIMIT, PROCESS_LIMITS, SESSION_NOTES_LIMIT, SESSION_SUMMARY_LIMIT, textLength } from '../lib/text-length';
import { mount } from './mini-render';

/* Textos con tope: se avisa antes de guardar y no se corta lo escrito. */

const dto = (file: string, field: string) => {
  const source = readFileSync(join(__dirname, '../../api/src', file), 'utf8');
  return Number([...source.slice(0, source.search(new RegExp(`\\b${field}[?!]:`))).matchAll(/@MaxLength\((\d+)\)/g)].pop()![1]);
};

it('los topes son los de la API', () => {
  expect(SESSION_NOTES_LIMIT).toBe(dto('sessions/dto/update-session-notes.dto.ts', 'notes'));
  expect(SESSION_SUMMARY_LIMIT).toBe(dto('sessions/dto/update-session-notes.dto.ts', 'internalSummary'));
  expect(NEW_SESSION_NOTE_LIMIT).toBe(dto('sessions/dto/create-session.dto.ts', 'notes'));
  for (const [field, limit] of Object.entries(PROCESS_LIMITS)) expect([field, limit]).toEqual([field, dto('clinical-processes/dto/create-clinical-process.dto.ts', field)]);
  expect(NEW_PATIENT_REASON_LIMIT).toBe(dto('patients/dto/create-patient.dto.ts', 'consultationReason'));
});

it('ningún campo del proceso clínico corta lo que se pega', () => {
  for (const file of ['components/NewProcessForm.tsx', 'app/patients/view/process/page.tsx', 'app/patients/page.tsx']) {
    expect([file, /maxLength/.test(readFileSync(join(__dirname, '..', file), 'utf8'))]).toEqual([file, false]);
  }
});

it('un emoji cuenta como uno, igual que en la API', () => {
  expect(textLength('año 🙂')).toBe(5);
});

describe('LimitedTextarea', () => {
  const parts = (view: ReturnType<typeof mount>) => ({ field: view.find('textarea').props, count: view.find('small').props, said: view.find('span', (p) => p.role === 'status') });

  it.each([['sin controlar', { defaultValue: '123456789' }], ['controlado', { value: '123456789' }]])('%s: no corta, avisa y se quita al acortar', (_name, props) => {
    const view = mount(<LimitedTextarea limit={10} name="notes" {...props} />);
    const type = (text: string) => { if ('value' in props) view.update(<LimitedTextarea limit={10} name="notes" value={text} />); else view.change('textarea', () => true, text); };
    expect(view.text()).toBe('9 de 10 caracteres');
    expect(parts(view).field.maxLength).toBeUndefined();
    expect(parts(view).count.className).toContain('is-near');
    type('123456789012');
    expect(view.text()).toContain('12 de 10 caracteres. Sobran 2: acórtalo para poder guardar.');
    expect(view.text()).toContain('Has superado el límite de 10 caracteres.');
    expect(parts(view).field['aria-invalid']).toBe(true);
    type('1234567890');
    expect(view.text()).toBe('10 de 10 caracteres');
    expect(parts(view).field['aria-invalid']).toBeUndefined();
  });

  it('un campo corto solo enseña el contador al acercarse, y conserva su propia ayuda', () => {
    const view = mount(<LimitedInput limit={10} name="title" defaultValue="corto" aria-describedby="ayuda" />);
    expect(view.find('small').props.hidden).toBe(true);
    expect(view.find('input').props['aria-describedby']).toMatch(/^ayuda .+-count$/);
    view.change('input', () => true, 'demasiado largo');
    expect(view.find('small').props.hidden).toBe(false);
    expect(view.text()).toContain('Sobran 5');
    expect(view.find('input').props['aria-invalid']).toBe(true);
  });

  it('al vaciar el formulario, el contador vuelve al texto inicial', async () => {
    let reset: () => void = () => undefined;
    const field = { defaultValue: 'uno', form: { addEventListener: (_type: string, fn: () => void) => { reset = fn; }, removeEventListener: () => undefined } };
    const view = mount(<LimitedTextarea limit={10} name="goals" defaultValue="uno" />, () => field);
    view.change('textarea', () => true, 'demasiado largo');
    reset();
    await view.settle();
    expect(view.text()).toBe('3 de 10 caracteres');
  });
});
