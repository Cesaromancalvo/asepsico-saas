import { DEMO_PATIENTS, FICTION_PREFIX, FORBIDDEN_DEMO_TERMS } from '../src/sample-data/demo-dataset';
import { SAMPLE_PATIENTS } from '../src/sample-data/sample-dataset';
import { SAMPLE_TODAY_HOURS, sampleTodaySlots } from '../src/sample-data/sample-today';
import { PREPARATION_EXCERPT_LENGTH } from '../src/sessions/session-preparation.service';

/** E1 · Jornada de ejemplo del espacio de prueba: horas de hoy y contenido de los pacientes con cita. */
const madrid = (date: Date) => new Intl.DateTimeFormat('es-ES', { timeZone: 'Europe/Madrid', hour: '2-digit', minute: '2-digit' }).format(date);
const local = (y: number, m: number, d: number, h: number, min = 0) => new Date(y, m - 1, d, h, min);
const today = SAMPLE_PATIENTS.flatMap((p) => p.processes.filter((x) => x.todaySlot !== undefined).map((process) => ({ patient: p, process })));

describe('E1 · horas de las citas de hoy', () => {
  it.each([
    ['laborable', local(2027, 1, 12, 9)],
    ['sábado', local(2027, 1, 16, 9)],
    ['domingo', local(2027, 1, 17, 9)],
    ['primer minuto del día', local(2027, 1, 12, 0, 1)],
    ['último minuto del día', local(2027, 1, 12, 23, 59)],
    ['cambio de hora de marzo (domingo)', local(2027, 3, 28, 9)],
    ['cambio de hora de octubre (domingo)', local(2027, 10, 31, 9)],
    ['fin de año', local(2027, 12, 31, 23, 30)],
  ])('%s: cuatro, el mismo día, a las horas previstas de Madrid', (_label, now) => {
    const slots = sampleTodaySlots(now);
    expect(slots.map(madrid)).toEqual(SAMPLE_TODAY_HOURS.map((h) => `${h}:00`));
    for (const slot of slots) expect(slot.toDateString()).toBe(now.toDateString());
  });

  it('pasada la última, esa va a la siguiente media hora (hasta las 21:00) y no se solapa con la anterior', () => {
    const base = sampleTodaySlots(local(2027, 1, 12, 9));
    const after = (minutes: number) => sampleTodaySlots(new Date(base[3].getTime() + minutes * 60_000));
    expect(after(-1).map(madrid)).toEqual(['10:00', '12:00', '16:00', '18:00']);
    expect(after(0).map(madrid)).toEqual(['10:00', '12:00', '16:00', '18:30']);
    expect(after(31).map(madrid)).toEqual(['10:00', '12:00', '16:00', '19:00']);
    expect(after(179).map(madrid)).toEqual(['10:00', '12:00', '16:00', '21:00']);
    expect(after(180).map(madrid)).toEqual(['10:00', '12:00', '16:00', '18:00']);
  });
});

describe('E1 · contenido de la jornada de ejemplo', () => {
  it('cuatro pacientes distintos, uno por hora y con proceso activo', () => {
    expect(today.map((t) => t.process.todaySlot).sort()).toEqual([0, 1, 2, 3]);
    expect(SAMPLE_TODAY_HOURS).toHaveLength(4);
    expect(new Set(today.map((t) => t.patient)).size).toBe(4);
    for (const t of today) expect(t.process.status).toBe('ACTIVE');
  });

  it('todos con nota propia que cabe entera, objetivo activo y material; al menos dos con tarea entregada', () => {
    for (const { patient, process } of today) {
      const note = process.latestNotes![0];
      expect(note.length).toBeGreaterThan(200);
      expect(note.length).toBeLessThanOrEqual(PREPARATION_EXCERPT_LENGTH);
      expect(process.latestNotes!.length).toBeLessThanOrEqual(process.pastSessions);
      expect(process.latestSummary).toBeTruthy();
      expect(patient.goals.some((g) => g.status === 'ACTIVE')).toBe(true);
      expect(patient.tasks.length).toBeGreaterThan(0);
      expect(patient.assessments.length).toBeGreaterThan(0);
    }
    expect(new Set(today.map((t) => t.process.latestNotes![0])).size).toBe(4);
    expect(today.filter((t) => t.patient.tasks.some((x) => x.status === 'SUBMITTED')).length).toBeGreaterThanOrEqual(2);
  });

  it('el último mensaje del paciente de prueba es suyo: queda uno sin leer', () => {
    const withMessages = SAMPLE_PATIENTS.filter((p) => p.messages.length);
    expect(withMessages).toHaveLength(1);
    expect(withMessages[0].messages.at(-1)!.from).toBe('PATIENT');
  });

  it('todo el texto lleva la marca de ficción, sin términos sensibles ni escalas con ítem de riesgo', () => {
    for (const p of SAMPLE_PATIENTS) {
      const narrative = [
        p.consultationReason, ...p.goals.flatMap((g) => [g.title, g.description]), ...p.messages.map((m) => m.body),
        ...p.tasks.flatMap((t) => [t.title, t.instructions, t.patientFeedback, t.reviewComment]),
        ...p.processes.flatMap((x) => [x.reason, x.goals, x.internalNotes, x.latestSummary, ...(x.latestNotes ?? [])]),
      ].filter((t): t is string => t !== undefined);
      for (const text of narrative) expect(text.startsWith(FICTION_PREFIX)).toBe(true);
      for (const a of p.assessments) expect(['GAD7', 'WHO5']).toContain(a.scaleCode);
    }
    const all = JSON.stringify(SAMPLE_PATIENTS).toLowerCase();
    for (const term of FORBIDDEN_DEMO_TERMS) expect(all).not.toContain(term);
  });

  it('el conjunto del script del operador no cambia: sin citas hoy ni notas propias', () => {
    for (const x of DEMO_PATIENTS.flatMap((p) => p.processes)) {
      expect([x.todaySlot, x.latestNotes, x.latestSummary]).toEqual([undefined, undefined, undefined]);
    }
  });
});
