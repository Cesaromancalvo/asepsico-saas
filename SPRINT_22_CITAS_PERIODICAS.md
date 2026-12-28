# Sprint 22 — Citas periódicas (22/12/2026)

> **Estado a 28/12/2026: en `main` y publicado.** PR #85, fusionada el 22/12/2026 (`f21a697`). BETA: solo para demo, sin datos de pacientes reales.
> La migración `20261222132826_citas_periodicas` está aplicada en producción desde el 23/12/2026.

## Objetivo

Muchas citas se repiten cada semana o cada dos semanas, a la misma hora. Hasta ahora había que crearlas una a una. Esta entrega permite crearlas de una vez y, después, mover o cancelar una sola o «esta y las siguientes».

La numeración salta los PR #61–#84, que no tienen documento de sprint propio (ver `ROADMAP_ASEPSICO.md`).

## Qué incluye

### Crear citas que se repiten

- Casilla «Repetir» en «Nueva cita»: cada semana o cada dos semanas, con un número de citas (de 2 a 26, contando la primera) o hasta una fecha incluida (máximo 26 citas).
- **Vista previa obligatoria en la pantalla:** antes de crear se ven todas las fechas, cuáles se crearán y cuáles no, con el motivo. Si cambian el paciente, la fecha, la duración o la repetición, hay que volver a verla.
- Una fecha no se crea si el profesional ya tiene otra cita, si hay una solicitud del portal pendiente a esa hora o si esa hora no existe ese día por el cambio de hora. **No se sustituye** por otra posterior. Si no cabe ninguna, no se crea nada.
- El alta vuelve a comprobar los choques al guardar; la vista previa es orientativa.
- Se mantiene la **hora local** de la consulta al cruzar los cambios de hora de marzo y octubre.
- La primera cita puede estar como mucho a dos años vista; al mover, la hora nueva de la cita elegida tiene el mismo tope.
- Las citas que se repiten se crean **sin nota**. Las notas se escriben después en cada cita.

### Mover o cancelar

- **«Solo esta»** (marcada al abrir) usa los endpoints de siempre.
- **«Esta y las siguientes»** afecta solo a las citas programadas y futuras de la serie con el mismo profesional, paciente y proceso que la elegida. Antes de confirmar, la pantalla dice cuántas son, hasta cuándo y con qué profesional.
- **Al mover,** las siguientes cambian los mismos días y pasan a la misma hora local. Las que tenían otro horario conservan el suyo.
- **Si alguna de las siguientes no cabe, no se mueve ninguna:** se enseña la lista y solo se sigue si se acepta dejar esas como están. Si la que choca es la propia cita elegida, no hay nada que aceptar: hay que elegir otra hora.
- **Al cancelar** se incluyen también las que tenían otro horario.

### Portal del paciente

- «Próximas citas» y la lista de citas que se pueden cambiar admiten hasta 60 (antes, 10). Se ven las 5 primeras y un botón «Ver las N citas».
- Los avisos que remiten a «Próximas citas» llevan un enlace a esa lista.

## Endpoints

Contrato y códigos de error en `packages/contracts/src/session-series.ts`. Prefijo `/api/v1`, sesión y CSRF como el resto de la agenda.

| Método y ruta | Qué hace |
|---|---|
| `POST /sessions/series/preview` | Vista previa de las fechas; no escribe |
| `POST /sessions/series` | Crea las fechas libres y devuelve las no creadas |
| `GET /sessions/:id/series` | A cuántas citas afectaría «esta y las siguientes» |
| `PATCH /sessions/:id/series/reschedule` | Mueve esta y las siguientes; `skipConflicts` acepta dejar las que no caben |
| `PATCH /sessions/:id/series/cancel` | Cancela esta y las siguientes |

«Solo esta» sigue en `PATCH /sessions/:id/reschedule` y `PATCH /sessions/:id/close`.

## Migración

`20261222132826_citas_periodicas` es **aditiva**: dos columnas opcionales en `Session` (`seriesId`, `seriesSlotAt`) y un índice por `workspaceId` y `seriesId`. No modifica las filas existentes: las citas actuales quedan como citas sueltas.

**Orden previsto:** copia de seguridad, migración y, después, fusión. El despliegue no ejecuta migraciones y el código nuevo necesita las dos columnas. El código anterior (`be20e92`) se ha probado con la base ya migrada y funciona, así que puede convivir con ella y volver atrás no exige deshacer la migración.

**Fechas:** código publicado el 22/12/2026; migración aplicada en producción el 23/12/2026.

## Seguridad

- **Multi-tenant:** lecturas y escrituras filtran por `workspaceId`.
- **Permisos:** los de una cita suelta. `OWNER`, `ADMIN` y `ASSISTANT`, sobre cualquier cita del espacio; `THERAPIST`, solo sobre las suyas (la de otro profesional → 403, auditado).
- **Mismas reglas que una cita suelta:** paciente no archivado y, para crear o mover, proceso activo.
- **Nada clínico:** las respuestas de estos endpoints solo llevan identificadores, fechas, horas y motivos de agenda. Tener nota no cambia ni el resultado ni la respuesta. `seriesId` es un dato de agenda; `seriesSlotAt` es interno y no sale en las vistas ni en la exportación clínica.
- **Todo o nada:** citas, auditoría y avisos se guardan en la misma transacción, con la agenda del profesional bloqueada para evitar solapes entre operaciones simultáneas.
- **Límite de peticiones** propio en la vista previa y en las escrituras.
- **Revisión de seguridad (Argos): aprobada**, API y pantalla, con sus condiciones incorporadas y con tests (`6d978f4`, `1110618`).

### Auditoría

- Una entrada por operación (`SessionSeries`): `SESSION_SERIES_CREATED`, `SESSION_SERIES_RESCHEDULED` o `SESSION_SERIES_CANCELLED`.
- Al mover o cancelar, además, una por cita (`Session`): `SESSION_RESCHEDULED_IN_SERIES` o `SESSION_CANCELLED_IN_SERIES`.

### Avisos

- **Al crear:** ninguno. La pantalla pide decírselo al paciente.
- **Al mover o cancelar varias:** un solo aviso al paciente en su portal, sin correo ni SMS. Las peticiones pendientes del portal sobre esas citas se cierran en la misma operación, sin un aviso aparte.
- **Al profesional:** un solo aviso en la app con el total de citas, si el cambio lo hace otra persona.
- Los recordatorios no cambian: cada cita genera el suyo según las preferencias de siempre.

## Decisiones técnicas

- **Cada cita de la serie es una `Session` normal** con un identificador común, no una regla que se calcula al leer. Agenda, notas, cierre y recordatorios siguen funcionando igual.
- **`seriesSlotAt` guarda la hora que toca según la pauta.** Si no coincide con la real, la cita tiene otro horario y un movimiento en bloque no la arrastra.
- **Las reglas para agendar pasan a un módulo compartido** (`session-booking.util.ts`) por la cita suelta y la serie.

## Límites conocidos

- **No tiene en cuenta los bloqueos de disponibilidad**, como las vacaciones. La vista previa lo dice y pide comprobarlos; el formulario de mover no repite ese texto.
- Solo semanal o quincenal, y 26 citas como máximo. No se puede ampliar una serie: se crea otra.
- No se puede convertir en serie una cita suelta que ya existe.
- «Esta y las siguientes» no cambia el lugar, el enlace, el tipo ni el profesional: solo fecha, hora y duración.
- El portal enseña como mucho 60 próximas citas.

## Verificación

Cifras de Quima, veredicto **APTA** sobre `b0f60ea`:

| Comprobación | Resultado |
|---|---|
| Tests de API con PostgreSQL real | 102 suites, 2287 tests en verde |
| Tests de web | 40 suites, 523 tests en verde |
| Typecheck, build y smoke | En verde |
| Comprobaciones HTTP | 76 |
| Comprobaciones en navegador | 56 |
| Código de `be20e92` con la base ya migrada | Funciona |

Después de `b0f60ea` hay dos commits: `ab96180` añade un test de API (un solo aviso al cancelar una serie con peticiones pendientes) y `4e56553` cambia dos textos de pantalla y sus tests. Tras `4e56553` se repitieron typecheck, los 523 tests de web y el build, en verde.

La suite `session-series-db` queda añadida al job `postgres-integration` del CI, y el control de configuración del CI la exige.

**CI de GitHub:** los dos checks (`Typecheck, tests and build` y `PostgreSQL migrations and real HTTP smoke test`) en verde en el último commit de la PR (`970412a`), en la fusión (`f21a697`) y en `main` a 28/12/2026 (`734840c`).

**Producción (comunicado, sin acta en el repositorio):** el 23/12 se comprobó que la agenda y el formulario para programar una cita cargan bien.

### No comprobado

- Safari, Firefox y un móvil físico.
- Lector de pantalla.
- En producción, el recorrido completo del criterio de aprobación.

## Pendiente

- Comprobar en producción, con datos ficticios, los puntos del criterio de aprobación.
- Recoger en `docs/STAFF_NOTIFICATIONS_API.md` el campo `seriesCount` y los textos en plural de los avisos al profesional.

## Criterio de aprobación

La entrega está implementada y publicada, pero **todavía no está validada**.

- CI en verde en la PR y en la fusión: **cumplido**.
- Migración aplicada en producción: **cumplido** el 23/12/2026, después de publicar el código (22/12/2026).

Pasará a validada para el piloto demo cuando conste por escrito, en el entorno demo, con datos ficticios: crear una serie con una fecha que choca, mover «esta y las siguientes», cancelar «solo esta» y ver en el portal la lista y un solo aviso por operación.
