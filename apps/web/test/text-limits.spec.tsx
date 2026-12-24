import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from '@jest/globals';
import LimitedTextarea from '../components/LimitedTextarea';
import { NEW_SESSION_NOTE_LIMIT, SESSION_NOTES_LIMIT, SESSION_SUMMARY_LIMIT, textLength } from '../lib/text-length';
import { mount } from './mini-render';

/* Textos con tope: se avisa antes de guardar y no se corta lo escrito. */

const dto = (file: string, field: string) => {
  const source = readFileSync(join(__dirname, '../../api/src/sessions/dto', file), 'utf8');
  return Number([...source.slice(0, source.search(new RegExp(`\\b${field}\\?:`))).matchAll(/@MaxLength\((\d+)\)/g)].pop()![1]);
};

it('los topes son los de la API', () => {
  expect(SESSION_NOTES_LIMIT).toBe(dto('update-session-notes.dto.ts', 'notes'));
  expect(SESSION_SUMMARY_LIMIT).toBe(dto('update-session-notes.dto.ts', 'internalSummary'));
  expect(NEW_SESSION_NOTE_LIMIT).toBe(dto('create-session.dto.ts', 'notes'));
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
});
