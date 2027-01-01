import { describe, expect, it, jest } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import * as ts from 'typescript';
import Icon from '../components/Icon';
import type { Viewer } from '../lib/clinical';
import { canRescheduleSession } from '../lib/reschedule';
import { sessionHref } from '../lib/routes';
import { canCloseSession } from '../lib/session-outcome';
import { sessionTypeLabel } from '../lib/session-type';

/*
 * Tarjeta y menú «⋯» de la agenda semanal (fase 2), revisión de Argos 29/11:
 *   1. ASSISTANT con una sesión ajena: ni la tarjeta ni el menú muestran notes, title ni processLabel.
 *   2. THERAPIST con una sesión ajena: no aparecen «Marcar como completada», «No asistió» ni «Cancelar».
 *
 * renderSession, menuItems y menuDetails viven dentro de AgendaPage y el repo no tiene jsdom, así
 * que el test extrae ESAS funciones del fuente real (app/agenda/page.tsx), las transpila y las
 * ejecuta con el estado de la página inyectado. Si alguien cambia la tarjeta o el menú, se prueba
 * el código nuevo. El menú se sustituye por un doble que pinta todo lo que el menú abierto
 * enseñaría (título, datos y opciones). Datos 100 % ficticios.
 */

const SOURCE = readFileSync(join(__dirname, '..', 'app/agenda/page.tsx'), 'utf8');

/** Texto de `function NAME(...) {...}` o `const NAME ... = {...};` (llaves equilibradas). */
function extract(name: string): string {
  const match = new RegExp(`(?:^|\\n)\\s*((?:function ${name}\\s*\\()|(?:const ${name}\\b))`).exec(SOURCE);
  if (!match) throw new Error(`No encuentro ${name} en app/agenda/page.tsx`);
  const start = match.index + match[0].indexOf(match[1]);
  let open = SOURCE.indexOf('{', match[1].startsWith('const') ? SOURCE.indexOf('=', start) : SOURCE.indexOf(')', start));
  let depth = 0;
  for (let i = open; i < SOURCE.length; i += 1) {
    if (SOURCE[i] === '{') depth += 1;
    else if (SOURCE[i] === '}') {
      depth -= 1;
      if (depth === 0) {
        const end = SOURCE[i + 1] === ';' ? i + 2 : i + 1;
        return SOURCE.slice(start, end);
      }
    }
  }
  throw new Error(`Llaves sin cerrar en ${name}`);
}

const TOP_LEVEL = ['STATUS_LABELS', 'MODALITY_LABELS', 'STATUS_CLASS', 'STATUS_ICONS', 'MODALITY_ICONS', 'formatTime', 'formatDuration', 'personInitials'];
const IN_PAGE = ['menuItems', 'menuDetails', 'renderSession'];

function compile() {
  const code = [...TOP_LEVEL, ...IN_PAGE].map(extract).join('\n\n');
  const js = ts.transpileModule(`${code}\nreturn { menuItems, menuDetails, renderSession };`, {
    compilerOptions: { jsx: ts.JsxEmit.React, target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.None },
  }).outputText;
  const deps = ['React', 'Icon', 'Link', 'SessionMenu', 'canCloseSession', 'canRescheduleSession', 'sessionHref', 'sessionTypeLabel',
    'viewer', 'now', 'movedId', 'getPatientName', 'showTherapistInitials', 'closeSession', 'setError', 'setSuccessMessage',
    'setNewSessionOpen', 'setReschedulingId'] as const;
  // eslint-disable-next-line @typescript-eslint/no-implied-eval
  const factory = new Function(...deps, js);
  return (env: { viewer: Viewer; now: Date }) => {
    const closeSession = jest.fn();
    const Link = ({ href, children, ...rest }: any) => React.createElement('a', { href, ...rest }, children);
    // Doble del menú «⋯»: todo lo que enseñaría abierto.
    const SessionMenu = ({ label, title, details, items }: any) =>
      React.createElement('div', { 'data-menu': label },
        React.createElement('strong', null, title),
        React.createElement('dl', null, details.map((d: any) => React.createElement('div', { key: d.term }, React.createElement('dt', null, d.term), React.createElement('dd', null, d.value)))),
        React.createElement('ul', null, items.map((item: any) => React.createElement('li', { key: item.key, 'data-key': item.key }, item.label))));
    const api = factory(React, Icon, Link, SessionMenu, canCloseSession, canRescheduleSession, sessionHref, sessionTypeLabel,
      env.viewer, env.now, null,
      (s: any) => (s.patient ? `${s.patient.firstName} ${s.patient.lastName}` : 'Paciente'),
      () => false, closeSession, () => undefined, () => undefined, () => undefined, () => undefined);
    return { ...api, closeSession } as { menuItems: (s: any) => any[]; menuDetails: (s: any) => any[]; renderSession: (s: any) => any; closeSession: jest.Mock };
  };
}

const build = compile();
const viewer = (role: Viewer['role'], userId: string): Viewer => ({ userId, role, isClinician: role !== 'ASSISTANT', firstName: null, lastName: null, workspaceName: null });

const NOW = new Date('2026-11-29T12:00:00.000Z');
const MARK = { notes: 'MARK-NOTA-SESION-AGENDA', summary: 'MARK-RESUMEN-INTERNO-AGENDA', title: 'MARK-TITULO-PROCESO-AGENDA', reason: 'MARK-MOTIVO-AGENDA' };

/** Sesión de OTRO profesional (t-otro), ya terminada y programada, con contenido clínico colado. */
function foreignSession(more: Record<string, unknown> = {}) {
  return {
    id: 'ses-ajena', patientId: 'pat-1', therapistId: 't-otro',
    startsAt: '2026-11-29T08:00:00.000Z', endsAt: '2026-11-29T08:50:00.000Z',
    status: 'SCHEDULED', type: 'INDIVIDUAL', location: 'Sala ficticia', videoCallUrl: null,
    patient: { id: 'pat-1', firstName: 'Paciente', lastName: 'Ficticio' },
    therapist: { id: 't-otro', firstName: 'Otra', lastName: 'Profesional' },
    // Lo que la API NO debe mandar en el listado; si un día llegara, la agenda no debe pintarlo.
    notes: MARK.notes, internalSummary: MARK.summary, title: MARK.title,
    clinicalProcess: { id: 'proc-1', modality: 'IN_PERSON', status: 'ACTIVE', title: MARK.title, consultationReason: MARK.reason },
    ...more,
  };
}

const markup = (env: ReturnType<typeof build>, session: any) => renderToStaticMarkup(env.renderSession(session));

describe('agenda semanal: ASSISTANT con una sesión ajena', () => {
  const env = build({ viewer: viewer('ASSISTANT', 'recepcion'), now: NOW });

  it.each([
    ['con lo que colara una API rota (proceso con título, notas, resumen)', foreignSession()],
    ['con la vista de recepción real (hasClinicalProcess, sin clinicalProcess)', foreignSession({ clinicalProcess: undefined, hasClinicalProcess: true })],
  ])('ni la tarjeta ni el menú «⋯» muestran notes, title ni processLabel %s', (_label, session) => {
    const html = markup(env, session);
    // El doble del menú está dentro de la tarjeta: se comprueban los dos a la vez.
    expect(html).toContain('data-menu="Acciones de la sesión de Paciente Ficticio');
    for (const marker of Object.values(MARK)) expect(html).not.toContain(marker);
    expect(html).not.toMatch(/"(notes|internalSummary|title)"/);
    // processLabel pinta «Proceso: …» con el título; el menú solo dice si NO hay proceso.
    expect(html).not.toMatch(/Proceso:/);
    const details = env.menuDetails(session).map((d) => `${d.term}=${d.value}`).join('|');
    for (const marker of Object.values(MARK)) expect(details).not.toContain(marker);
    expect(details.split('|').map((d) => d.split('=')[0])).toEqual(['Tipo', 'Duración', 'Profesional', 'Ubicación']);
  });
});

describe('agenda semanal: THERAPIST con una sesión ajena', () => {
  const env = build({ viewer: viewer('THERAPIST', 't-yo'), now: NOW });
  const session = foreignSession();

  it('el menú «⋯» no ofrece «Marcar como completada», «No asistió» ni «Cancelar»', () => {
    const items = env.menuItems(session);
    const labels = items.map((item) => item.label).join(' | ');
    expect(labels).not.toMatch(/Marcar como completada|No asistió|Cancelar/);
    expect(items.map((item) => item.key)).not.toEqual(expect.arrayContaining(['complete']));
    expect(items.some((item) => ['complete', 'noshow', 'cancel'].includes(item.key))).toBe(false);
  });

  it('la tarjeta (con el menú) tampoco: ni esas opciones ni el botón «Completar»', () => {
    const html = markup(env, session);
    expect(html).not.toMatch(/Marcar como completada|No asistió|Cancelar|Completar/);
  });

  it('control: con una sesión suya, ya terminada, sí aparecen las cuatro', () => {
    const own = foreignSession({ therapistId: 't-yo', therapist: { id: 't-yo', firstName: 'Yo', lastName: 'Misma' } });
    const keys = env.menuItems(own).map((item) => item.key);
    expect(keys).toEqual(expect.arrayContaining(['complete', 'noshow', 'cancel']));
    const html = markup(env, own);
    expect(html).toContain('Marcar como completada');
    expect(html).toContain('Marcar «No asistió»');
    expect(html).toContain('Cancelar sesión…');
    expect(html).toContain('aria-label="Completar la sesión de');
  });
});
