# Menú del móvil: botón «Más»

Vega · 24/12/2026 · Propuesta. Primera versión: un día de Fina, solo web (sin API ni base de datos).

## Problema y usuario

A 700 px o menos, la barra inferior enseña los cinco primeros apartados y corta el resto. Quien usa el móvil entre sesión y sesión no llega a Biblioteca, y a otros apartados solo por enlaces sueltos.

- Como psicóloga, quiero ver mi día, un paciente o un mensaje con un toque, y lo demás con dos.
- Como recepción, quiero ver a la primera si hay solicitudes de cita por responder.

## Decisiones

**1. Barra: cinco sitios.** Sale Avisos: la campana de arriba ya lleva el contador y «Ver todos los avisos».

| Rol | 1 | 2 | 3 | 4 | 5 |
|---|---|---|---|---|---|
| Titular, administración, terapeuta | Mi jornada | Agenda | Pacientes | Mensajes | Más |
| Asistente (no tiene Mensajes) | Mi jornada | Agenda | Pacientes | Solicitudes | Más |

**2. Dentro de «Más».** Panel que sube desde abajo, con icono y nombre por fila, en este orden:

| Grupo | Apartados |
|---|---|
| Portal del paciente | Solicitudes de cita · Altas del portal · QR de alta |
| Clínica | Seguimiento · Biblioteca |
| Consulta | Gestión («Cobros y pagos») · Equipo · Datos y piloto («Exportar datos») |

El portal va primero porque es lo que puede tener algo pendiente. Los textos entre paréntesis son una segunda línea de ayuda; el nombre es el del ordenador, salvo «Solicitudes de cita», que ya se usa en Agenda.

**«Mi cuenta» va en el menú de las iniciales**, encima de «Cerrar sesión», y no se repite en «Más». Depende de `feat/cerrar-sesion-movil`: esta tarea se hace encima de esa rama. Si no se publica antes, «Mi cuenta» va al final de «Consulta».

**3. Permisos por rol.** No cambian: barra, «Más» e iniciales salen de la misma lista y reglas que el menú del ordenador.

| Quién | Qué ve en «Más» |
|---|---|
| Autónomo (titular) y administración | Todo lo de la tabla |
| Profesional de un centro (terapeuta) | Todo menos Equipo |
| Asistente | Altas del portal, Seguimiento, Biblioteca, Gestión, Datos y piloto. Sin QR ni Equipo; Solicitudes ya está en su barra |

Un grupo vacío no se pinta. El menú solo muestra nombres de apartados y un número: nunca pacientes, motivos ni nada clínico. Ocultar un enlace no protege: la API sigue decidiendo.

**4. Pendientes.** El número de solicitudes sale en «Más» y, al abrirlo, en «Solicitudes de cita». Para asistente, en «Solicitudes» de la barra. Es el contador que ya existe, con su alcance: el terapeuta cuenta las suyas; los demás, las del espacio. Sin pendientes no hay número; por encima de 99, «99+». Las condiciones por aceptar se avisan en las iniciales, no aquí.

## Criterios de aceptación

Se comprueban a 390 y a 320 px de ancho, con cada rol.

1. **Dado** un rol, **cuando** abre la app, **entonces** ve los cinco sitios de su fila, con el nombre entero, sin cortes ni desplazamiento horizontal, y cada uno mide al menos 44 × 44 px.
2. **Dado** un rol, **cuando** suma barra, «Más», campana e iniciales, **entonces** llega a los mismos apartados que en su menú del ordenador, ni uno más ni uno menos.
3. **Dado** que toca «Más», **entonces** se abre el panel con título «Más» y botón «Cerrar»; si no cabe en alto, se desplaza por dentro y la última fila no queda tapada por la barra ni por el borde del teléfono.
4. **Dado** el panel abierto, **cuando** elige un apartado, **entonces** navega y el panel se cierra. También se cierra con «Cerrar», tocando fuera, con Escape o si el ancho pasa de 700 px.
5. **Dado** que está en un apartado de «Más», **entonces** «Más» aparece marcado y, dentro, la fila es la página actual (`aria-current="page"`). En Solicitudes no se marca Agenda.
6. **Dado** que hay 2 solicitudes, **entonces** «Más» muestra «2» y el lector dice «Más, 2 solicitudes de cita pendientes»; al resolver una, baja a 1 sin recargar. Para asistente, lo mismo en «Solicitudes», y «Más» sin número.
7. **Teclado:** «Más» se abre con Intro y Espacio; el foco entra en el panel, no sale de él mientras está abierto y vuelve a «Más» al cerrarlo sin navegar. El foco siempre se ve.
8. **Lector de pantalla (VoiceOver en iPhone):** «Más» se anuncia como botón y dice si está abierto; el panel, como diálogo con nombre; los grupos, con su nombre; los apartados, como enlaces. Lo cortado u oculto no se lee ni recibe foco.
9. **Dado** un ancho de 701 px o más, **entonces** el menú no cambia.
10. **Dado** que se abren a la vez «Más», campana o iniciales, **entonces** solo queda abierto el último.

Quima cubre 2, 5 y 6 con tests por rol. Argos confirma que ningún rol gana apartados.

## Fuera de alcance

- Personalizar u ordenar la barra; buscador; gestos de arrastre.
- Cambiar nombres, orden o permisos del menú del ordenador.
- Contadores nuevos (altas del portal, tareas por revisar, cobros).
- Adaptar al móvil las pantallas de destino; el portal del paciente.
- El panel interno de la plataforma, que sigue solo en el ordenador.

## Riesgos

- **Avisos deja de tener sitio en la barra:** si alguien no lo encuentra en las primeras pruebas, se añade a «Más».
- **Administración que no atiende pacientes** conserva Mensajes en la barra aunque le sirva poco. Se acepta para no crear otra variante.
- **RGPD:** sin datos nuevos ni almacenamiento en el navegador.

## Preguntas abiertas

Ninguna bloquea el desarrollo.
