import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import MemberRemovalDialog from '../components/MemberRemovalDialog';
import { mount } from './mini-render';

/* Comportamiento real de la ventana de baja y reasignación. Datos 100 % ficticios. */

const pending = { activeProcesses: 0, pausedProcesses: 0, futureSessions: 3, pendingAppointmentRequests: 0 };
const preview = {
  userId: 'a1', role: 'THERAPIST', status: 'REMOVED', ...pending,
  reassignTargets: [{ userId: 'b1', firstName: 'Bea', lastName: 'Ficticia' }, { userId: 'c1', firstName: 'Carlos', lastName: 'Ficticio' }],
};

describe('ventana de baja y reasignación', () => {
  const globals = globalThis as any;
  const original = { fetch: globals.fetch, raf: globals.requestAnimationFrame, document: globals.document };
  let sent: { url: string; body: unknown }[];
  let moved: { processes: number; futureSessions: number };

  beforeEach(() => {
    sent = [];
    moved = { processes: 0, futureSessions: 0 };
    globals.document = { activeElement: null, cookie: '', contains: () => false };
    globals.requestAnimationFrame = () => 0;
    globals.fetch = async (url: string, init?: RequestInit) => {
      if (String(url).endsWith('/removal-preview')) return new Response(JSON.stringify(preview));
      sent.push({ url: String(url), body: JSON.parse(String(init?.body)) });
      return new Response(JSON.stringify({ userId: 'a1', reassignment: { toUserId: 'b1', ...moved }, pending }));
    };
  });
  afterEach(() => { globals.fetch = original.fetch; globals.requestAnimationFrame = original.raf; globals.document = original.document; });

  async function open(mode: 'remove' | 'reassign') {
    const onDone = jest.fn();
    const node = () => ({ open: false, showModal() { this.open = true; }, close: () => undefined, focus: () => undefined, scrollIntoView: () => undefined });
    const view = mount(<MemberRemovalDialog target={{ userId: 'a1', name: 'Ana Ficticia', mode }} onClose={() => undefined} onDone={onDone} />, node);
    await view.settle();
    return { view, onDone };
  }

  it('no preselecciona a nadie y la frase de las notas es la fija, con y sin destino', async () => {
    const { view } = await open('reassign');
    expect(view.find('select').props.value).toBe('');
    expect(view.text()).toContain('Las notas internas de Ana Ficticia, si las hay, se conservan con su autoría y no las verá el nuevo profesional.');
    expect(view.text()).not.toMatch(/verá que existen/);
    view.change('select', () => true, 'b1');
    expect(view.text()).toContain('si las hay, se conservan con su autoría y no las verá Bea Ficticia.');
  });

  it('dar de baja con «Pasarlos» marcado y sin elegir a nadie no envía nada', async () => {
    const { view } = await open('remove');
    await view.submit();
    expect(sent).toEqual([]);
    expect(view.text()).toContain('Elige a quién pasar su trabajo o marca «Decidir después».');
  });

  it('si no pasa nada, ni el título ni la página dicen que se ha reasignado', async () => {
    const { view, onDone } = await open('reassign');
    view.change('select', () => true, 'b1');
    await view.submit();
    expect(sent).toHaveLength(1);
    expect(view.find('h2').children).toEqual(['No se ha pasado nada']);
    expect(view.text()).toContain('Prueba con el profesional que lleva ya a esos pacientes');
    expect(view.text()).not.toMatch(/reasignado|notas/);
    expect(onDone).toHaveBeenCalledWith('');
  });

  it('si pasa algo, sigue diciendo «Trabajo reasignado»', async () => {
    moved = { processes: 1, futureSessions: 0 };
    const { view, onDone } = await open('reassign');
    view.change('select', () => true, 'b1');
    await view.submit();
    expect(view.find('h2').children).toEqual(['Trabajo reasignado']);
    expect(onDone).toHaveBeenCalledWith('Trabajo de Ana Ficticia reasignado.');
  });
});
