/*
 * Configuración de la landing de AsePsico.
 * Es el único sitio que hay que tocar para cambiar enlaces, datos legales o encender/apagar bloques.
 * Sin dependencias ni peticiones a terceros (la única petición de red es a la API propia de la
 * lista de espera, WAITLIST_API_URL: una petición técnica al cargar la portada para despertarla y
 * pedir el token del formulario, y el envío del formulario).
 */
window.ASEPSICO_CONFIG = Object.freeze({
  // API de la lista de espera propia (FEATURES.ownWaitlistForm). Contrato: docs/WAITLIST_API.md.
  // Es el ÚNICO sitio con esta URL: si cambia el host, cambiar también connect-src en la CSP
  // (apps/landing/README.md) y CONNECT_ORIGINS en scripts/check-landing.mjs.
  WAITLIST_API_URL: 'https://asepsico-api.onrender.com/api/v1',

  // Versión de la política que acepta quien se apunta (se envía en privacyPolicyVersion). Tiene que
  // coincidir con la que muestra /privacidad-lista-espera/ y estar entre las que acepta la API
  // (desplegar la API antes que la landing al cambiarla). v8 (oferta «Pide tu espacio de prueba»):
  // `phone` opcional, sin `contactPreference`, y `situation` dice si pasa consulta en España
  // (SELF_EMPLOYED y PRACTICE → solicitud de espacio; STUDENT y OTHER = fuera de España → lista de espera).
  // La v7 queda archivada en /privacidad-lista-espera/v7/ (y v1–v6 en sus carpetas).
  WAITLIST_POLICY_VERSION: 'lista-espera-v8',

  // RED DE SEGURIDAD: formulario de Google Forms, solo si FEATURES.ownWaitlistForm está apagado.
  // Se abre como enlace normal en una pestaña nueva: nunca incrustado.
  FORM_URL: 'https://forms.gle/ceKKYV85j1rq4EHZ9',

  // Política de privacidad del formulario propio (página de la web, versión lista-espera-v8; las anteriores están en /privacidad-lista-espera/v1/ a /v7/).
  // Los enlaces ya van con este href en el HTML; esta constante solo lo sobrescribe si cambia.
  FORM_PRIVACY_URL: '/privacidad-lista-espera/',

  // Política de la versión con Google Forms (lista-espera-v1). Solo se enlaza si se apaga
  // FEATURES.ownWaitlistForm. En ese caso, el enlace de privacidad DENTRO del Google Form también
  // tiene que apuntar aquí (se cambia a mano en Google Forms).
  FORM_PRIVACY_URL_FALLBACK: '/privacidad-lista-espera/v1/',

  // Email de contacto del pie y de las páginas legales.
  CONTACT_EMAIL: 'asepsico1@gmail.com',

  // Texto del desplegable "Precios" (sin uso: FEATURES.pricingDetails está apagado).
  // Solo se muestra si FEATURES.pricingDetails es true y este texto no está vacío.
  PRICING_TEXT: '',

  // Cuenta "Lo que te cuesta hoy" (FEATURES.savingsCalculator). La web NO dice cuánto ahorra
  // AsePsico. Solo suma las horas que la persona escribe, las pasa al mes y,
  // si escribe el valor de su hora, a euros. Sin supuestos de ahorro, sin precios ni coste de la
  // herramienta (restarlo daría a entender que AsePsico elimina todo ese tiempo).
  SAVINGS: Object.freeze({
    // Mes medio: 46 semanas de trabajo al año (6 de vacaciones y festivos) entre 12 meses = 3,83.
    WEEKS_PER_YEAR: 46,
    // Límites: horas a la semana por tarea y valor de la hora en euros. Los campos empiezan vacíos:
    // el resultado inicial es 0 (sin cifras de ejemplo como valor).
    MAX_HOURS: 40,
    MAX_VALUE: 500,
    // Tareas, en este orden. Para cambiar una tarea basta con editar esta lista:
    // id (único, sin espacios), label (etiqueta), help (una línea bajo la etiqueta) y placeholder
    // (ejemplo en gris dentro del campo: NO cuenta en el cálculo).
    // Los campos, el gráfico y la leyenda se generan solos.
    TASKS: Object.freeze([
      Object.freeze({ id: 'agenda', label: 'Agenda, citas y recordatorios', placeholder: '1,5',
        help: 'Dar y cambiar citas, gestionar cancelaciones y huecos, recordar citas por WhatsApp o por teléfono.' }),
      Object.freeze({ id: 'sesiones', label: 'Preparar sesiones, notas e informes', placeholder: '6',
        help: 'Antes y después de la sesión: releer y escribir notas, actualizar la historia clínica y hacer informes.' }),
      Object.freeze({ id: 'material', label: 'Material y seguimiento entre sesiones', placeholder: '3',
        help: 'Hacer o adaptar fichas y tareas, enviarlas y recogerlas, corregir escalas y contestar mensajes.' }),
      Object.freeze({ id: 'papeleo', label: 'Papeleo, facturas y gestoría', placeholder: '2',
        help: 'Altas, consentimientos y protección de datos; facturas, cobros, gestoría y volantes de mutuas.' }),
    ]),
    }),

  // Espacio con pacientes inventados (fase E, opción DM de Lex, landing-v2-textos §3.2): el enlace
  // «Escríbeme ESPACIO por DM» (a Instagram, enlace normal) debajo de los botones del hero, de la lista de
  // espera y de la llamada final, y las respuestas 1, 2 y 5 del FAQ en su versión E. Se oculta solo en la
  // pausa de Navidad: del PAUSE_FROM al PAUSE_TO, ambos incluidos, con la fecha de TIME_ZONE. En la pausa
  // aparece además el aviso «Del 24 de diciembre al 6 de enero no respondo mensajes…» (Texto C).
  // Sin JavaScript no aparece nada de esto: se ve la versión de la lista de espera, segura en cualquier fecha.
  // Lex (§3.5) proponía empezar la pausa el 23/12; Vega y Atelier, el 24/12. Si cambia, basta con PAUSE_FROM.
  ESPACIO: Object.freeze({
    TIME_ZONE: 'Europe/Madrid',
    PAUSE_FROM: '2026-12-24',
    // Aviso «a partir del 7 de enero» de la oferta con formulario (Lex, oferta-espacio §3.3): desde el
    // 23/12 a las 00:00 hasta PAUSE_TO, encima de los botones y en la pantalla de gracias. Hay que
    // quitarlo el 07/01 (pasa solo: depende de la fecha).
    AVISO_FROM: '2026-12-23',
    PAUSE_TO: '2027-01-06',
  }),

  // El NIF y el domicilio del titular NO están en el código: aviso-legal/ y privacidad/ llevan
  // marcadores NIF y DOMICILIO entre dobles corchetes, que rellena apps/landing/build.mjs al publicar.

  FEATURES: Object.freeze({
    // Formulario propio de la lista de espera (sección #apuntate), enviado con fetch a WAITLIST_API_URL.
    // ENCENDIDO. Si se apaga, la sección desaparece y todos los botones vuelven al Google Form
    // (FORM_URL) con la política v1 (FORM_PRIVACY_URL_FALLBACK).
    ownWaitlistForm: true,

    // Calculadora "¿Cuánto tiempo te lleva lo que no sale en la agenda?".
    // APAGADA.
    calculadora: false,

    // Pregunta frecuente "Soy paciente, ¿puedo apuntarme?" con el 024 y el 112.
    // ENCENDIDA.
    faqPacientes: true,

    // Enlace a Instagram @asepsico en el pie. APAGADO hasta que se corrija la bio.
    instagram: false,

    // Cuenta "Lo que te cuesta hoy": horas a la semana y al mes de tareas administrativas, su valor en
    // euros si se escribe el valor de la hora y el reparto en %. Sin ahorro ni precios. Todo en el navegador.
    // ENCENDIDA.
    savingsCalculator: true,

    // Enlace «Escríbeme ESPACIO por DM» y FAQ en versión E (ver ESPACIO arriba). ENCENDIDO.
    // Requisitos de Lex antes de publicarlo (landing-v2-textos §3.1): condiciones demo en producción con
    // fin el 30/06/2027, db:purge-workspace en marcha, C3-a publicada en /privacidad y el Jefe puede
    // contestar en 2 días laborables. Si falta alguno, apagarlo: la web vuelve a la lista de espera.
    espacioDM: true,

    // Sección del fundador con la foto F1 y «Te contesto yo» con su avatar (plantillas tpl-fundador y
    // tpl-fundador-avatar de index.html). APAGADA hasta tener la foto en /img/fundador/ (sin EXIF).
    fundadorFoto: false,

    // Captura real C1 / C1-m en el hero, en lugar del dibujo (plantilla tpl-captura-hero). APAGADA hasta
    // tener las capturas en /img/capturas/, revisadas por Argos, con el alt de Mou. En el mismo despliegue
    // hay que cambiar en /aviso-legal/ la frase de «diseños o prototipos» (Lex §2.3).
    capturasReales: false,

    // Desplegable "Precios" en la tarjeta del piloto. APAGADO: sin precios en la web.
    pricingDetails: false,
  }),
});
