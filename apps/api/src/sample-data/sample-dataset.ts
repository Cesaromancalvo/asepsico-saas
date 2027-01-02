/**
 * E1 · Espacio de prueba listo para mirar. Conjunto FIJO que se carga al registrarse por invitación
 * en el piloto demo: solo pacientes del titular (sin cuentas demo de recepción ni de terapeuta; las
 * clínicas con varios profesionales quedan fuera de E1), UN único paciente con acceso al portal
 * (SAMPLE_PORTAL_PATIENT), citas hoy, esta semana y la siguiente, y tareas pendientes, respondidas
 * y revisadas. Se deriva de DEMO_PATIENTS para no mantener dos copias de los textos.
 *
 * SAMPLE_DAY completa a los pacientes con cita hoy para que «Preparar la sesión» tenga contenido en
 * todas: notas propias, objetivos y tareas entregadas. Mismas reglas de contenido que demo-dataset.ts.
 */
import { DEMO_PATIENTS, DemoPatientSpec, DemoProcessSpec, DemoTaskSpec, T } from './demo-dataset';

export const SAMPLE_PORTAL_PATIENT = { firstName: 'Paciente', lastName: 'Demo' } as const;

interface SampleDayExtra {
  process: Required<Pick<DemoProcessSpec, 'todaySlot' | 'latestNotes' | 'latestSummary' | 'internalNotes'>>;
  tasks?: DemoTaskSpec[];
  assessments?: DemoPatientSpec['assessments'];
  messages?: DemoPatientSpec['messages'];
}

/** Por nombre completo. `todaySlot`: posición en SAMPLE_TODAY_HOURS (sample-today.ts). */
const SAMPLE_DAY: Record<string, SampleDayExtra> = {
  'Paciente Demo': {
    process: {
      todaySlot: 0,
      latestNotes: [
        T('Cuenta que ha cerrado el ordenador a su hora tres de los cinco días. Los martes le cuesta más, porque tiene una reunión inventada a última hora. Se repasa la planificación semanal y se ve qué le ha funcionado. Queda en practicar la respiración y en anotar los momentos de tensión. Para la próxima sesión: ver el registro y hablar de los martes.'),
        T('Trae la planificación semanal rellena. Ha incluido dos descansos y ha respetado uno. Se comenta qué pasó con el otro y se ajusta el horario de la semana siguiente.'),
      ],
      latestSummary: T('Resumen interno de ejemplo: avanza con la desconexión. Empezar por el registro y preguntar por los martes.'),
      internalNotes: T('Nota interna de ejemplo: valorar espaciar sesiones en un mes.'),
    },
    messages: [
      { from: 'PATIENT', body: T('Ya he enviado la práctica de respiración. ¿Podemos comentarla en la próxima sesión?'), daysAgo: 1 },
    ],
  },
  'Ana Prueba': {
    process: {
      todaySlot: 1,
      latestNotes: [
        T('Explica que ya se orienta por el barrio nuevo y que ha repetido dos veces en la misma cafetería inventada. Le apetece conocer gente, pero no sabe por dónde empezar. Se hace una lista de actividades de grupo que le han gustado otras veces. Queda en buscar dos cerca de casa. Para la próxima sesión: ver qué ha encontrado y elegir una.'),
        T('Habla de cómo ha organizado la casa y los horarios. Mantiene la llamada semanal con sus amistades y la valora mucho. Se acuerda seguir con ella.'),
      ],
      latestSummary: T('Resumen interno de ejemplo: buena disposición. Preguntar por las dos actividades que ha buscado.'),
      internalNotes: T('Nota interna de ejemplo: repasar en un mes el objetivo de nuevas rutinas.'),
    },
  },
  'Marco Ejemplo': {
    process: {
      todaySlot: 2,
      latestNotes: [
        T('Cuenta una reunión inventada en la que propuso otro reparto de tareas y el equipo lo escuchó. Se notó tranquilo al empezar y más inseguro cuando le hicieron preguntas. Se ensaya esa parte con un ejemplo y se anotan dos frases que le resultan naturales. Para la próxima sesión: contar cómo ha ido la reunión del jueves.'),
        T('Se repasan tres conversaciones recientes de trabajo (inventadas). Distingue bien entre pedir y exigir. Elige una situación para ensayar en la sesión siguiente.'),
      ],
      latestSummary: T('Resumen interno de ejemplo: empezar por la reunión del jueves.'),
      internalNotes: T('Nota interna de ejemplo: le ayudan los ejemplos prácticos.'),
    },
    tasks: [
      { title: T('Registro de una reunión de trabajo'), instructions: T('Apunta qué querías decir, qué dijiste y cómo te sentiste.'), status: 'COMPLETED', dueInDays: -4, patientFeedback: T('Dije casi todo lo que llevaba pensado.'), reviewComment: T('Gracias por apuntarlo con tanto detalle. Lo vemos en la sesión.') },
    ],
    assessments: [{ scaleCode: 'WHO5', answers: [3, 4, 3, 3, 4], daysAgo: 7 }],
  },
  'Julia Ejemplar': {
    process: {
      todaySlot: 3,
      latestNotes: [
        T('Trae preparado el principio de una presentación de clase inventada. Lo lee en voz alta dos veces y la segunda va más despacio. Comenta que lo que más le preocupa son los primeros dos minutos. Se divide la presentación en tres partes cortas. Queda en escribir el guion de la primera. Para la próxima sesión: leer el guion y ensayarlo.'),
        T('Primera sesión del proceso. Explica qué presentaciones tiene este curso (ficticio) y cuál le gustaría preparar primero. Se acuerdan el objetivo y la frecuencia.'),
      ],
      latestSummary: T('Resumen interno de ejemplo: reservar los últimos veinte minutos para el ensayo.'),
      internalNotes: T('Nota interna de ejemplo: tiene una presentación inventada a final de mes.'),
    },
    tasks: [
      { title: T('Guion de la primera parte de la presentación'), instructions: T('Escribe en media página lo que quieres contar al principio.'), status: 'SUBMITTED', dueInDays: -1, patientFeedback: T('Lo he escrito y me ha salido más corto de lo que pensaba.') },
    ],
  },
};

export const SAMPLE_PATIENTS: DemoPatientSpec[] = DEMO_PATIENTS.filter((p) => p.clinician === 'OWNER').map((p) => {
  const portal = p.firstName === SAMPLE_PORTAL_PATIENT.firstName && p.lastName === SAMPLE_PORTAL_PATIENT.lastName;
  const extra = SAMPLE_DAY[`${p.firstName} ${p.lastName}`];
  return {
    ...p,
    portal,
    tasks: [...p.tasks, ...(extra?.tasks ?? [])],
    assessments: [...p.assessments, ...(extra?.assessments ?? [])],
    // Mensajes solo con el paciente que tiene portal (sin portal no podría haberlos escrito).
    messages: portal ? [...p.messages, ...(extra?.messages ?? [])] : [],
    processes: p.processes.map((x) => (x.status === 'ACTIVE' && extra ? { ...x, ...extra.process } : x)),
  };
});
