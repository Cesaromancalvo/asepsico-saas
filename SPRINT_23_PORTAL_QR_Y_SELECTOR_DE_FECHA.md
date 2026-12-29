# Sprint 23 — Portal con código QR en consulta, verificación en dos pasos y selector de fecha y hora (28/12/2026)

> **Estado a 29/12/2026: en `main` y publicado.** PR #92, fusionada el 28/12/2026 (`aded9c9`). BETA: solo para demo, sin datos de pacientes reales.
> Sin migraciones. Falta validar el recorrido completo en producción con datos ficticios.

## Objetivo

- Que el paciente active su acceso al portal en la consulta, con un código QR que le da quien le trata, y elija él su contraseña.
- Que elegir la fecha y la hora de una cita sea cómodo también en el móvil.

La numeración salta los PR #86–#91, que no tienen documento de sprint propio (ver `ROADMAP_ASEPSICO.md`).

## Qué incluye

### Portal con código QR en consulta

1. **Preparar la cuenta.** Desde la ficha del paciente se indica su correo. Pueden hacerlo el titular, administración, recepción o quien le trata. La cuenta queda pendiente de activar.
2. **Dar el código.** Solo quien trata al paciente. Comprueba con él el correo y le enseña el código en pantalla.
3. **Activar.** El paciente lo abre en su móvil, ve con qué correo entrará, lee la información y las normas si aún no constan aceptadas y elige su contraseña. Activar no inicia sesión: después entra con su correo y su contraseña.

- El código es de **un solo uso** y caduca en **1 hora**. Pedir otro anula el anterior.
- Sirve para activar, reactivar o poner una contraseña nueva.
- «Abrir en este equipo» cierra antes las sesiones abiertas en ese navegador.
- La ficha explica por qué no se puede dar el código cuando no procede.
- Si acepta una solicitud de alta alguien que no trata al paciente, la cuenta queda preparada y el código lo da su profesional.
- Si la sesión del portal se cierra con la página abierta, se pide volver a entrar y lo escrito sigue en pantalla. No se guarda en el navegador.

### Verificación en dos pasos

- Al activarla, el segundo factor, los códigos de recuperación y la sesión nueva se guardan en la misma operación: o queda completa o no cambia nada.
- La pantalla de acceso al portal de un paciente indica si falta activar la verificación en dos pasos y enlaza a los ajustes.

### Selector de fecha y hora

- Selector propio al crear, repetir y mover citas. Envía los mismos valores que los campos del navegador.
- Calendario con semana de lunes a domingo; en pantallas estrechas sale desde abajo.
- Horas cada 15 minutos en la lista, y cualquier minuto escribiéndolo («11:25», «11.25», «1125» o «9»).
- Una hora a medio escribir no guarda la cita.

### Detalles del móvil y de los formularios

- Los avisos de la agenda no tapan los campos ni mueven los botones.
- Los nombres muy largos y los campos de contraseña no ensanchan la página.
- Al cerrar el menú «Más», el foco vuelve al botón, también en Safari.
- Los desplegables tienen el mismo aspecto que las cajas de texto y no cortan los textos largos.
- Al pegar un texto largo en los formularios clínicos y de gestión, no se recorta sin avisar.
- En Mensajes, el aviso de un envío fallido se mantiene al buscar.

## Endpoints

Contrato y códigos de error en `packages/contracts/src/portal-account.ts`. Prefijo `/api/v1`.

| Método y ruta | Qué hace |
|---|---|
| `GET /patients/:patientId/portal-accounts` | Cuentas del paciente y lo que puede hacer quien pregunta; nunca devuelve el código |
| `POST /patients/:patientId/portal-account` | Prepara la cuenta, sin código |
| `PATCH /patients/:patientId/portal-accounts/:accountId/email` | Cambia el correo; la cuenta vuelve a quedar pendiente |
| `POST /patients/:patientId/portal-accounts/:accountId/activation-code` | Da el código; solo quien trata |
| `DELETE /patients/:patientId/portal-account` | Desactiva las cuentas del paciente y anula sus códigos |
| `POST /public/portal-signup/activation-info` | Qué cuenta abre el código; no lo gasta |
| `POST /public/portal-signup/activate` | Usa el código y guarda la contraseña |

`POST /patients/:patientId/portal-account/activation-link` se retira.

## Seguridad

Detalle en `docs/SECURITY_BASELINE.md`.

- **Relación asistencial, no rol:** el código exige un proceso activo con ese paciente, comprobado otra vez al guardar. Lo mismo para cambiar el modo de acceso o el correo de una cuenta ya usada.
- **Nadie del equipo elige ni ve una contraseña** del portal.
- **Multi-tenant:** lecturas y escrituras filtran por `workspaceId`.
- **Aviso a los demás profesionales** que tratan al paciente cuando se da un código o se cambia el correo.
- **Sesiones:** al usar el código se cierran las sesiones anteriores del portal.
- **Rutas públicas:** límite de intentos por IP, sin caché, sin `Referer` y con la misma respuesta para cualquier código que no valga. El código se borra de la dirección al leerlo.
- **Auditoría** en la misma transacción que cada cambio, y registro de las acciones denegadas.
- **Revisión de seguridad (Argos): aprobada** sobre `789f704`.

## Decisiones técnicas

- **Preparar la cuenta y dar el código son dos pasos.** Recepción puede adelantar el trabajo sin intervenir en la entrega.
- **La API dice qué puede hacer quien pregunta** y por qué no, y lo vuelve a comprobar en cada acción.
- **El selector trabaja con textos** (`AAAA-MM-DD` y `HH:MM`), no con instantes. La conversión a la hora de la consulta sigue en cada formulario.

## Límites conocidos

- Las cuentas de tutor solo se activan con pacientes de ejemplo en el entorno de demostración.
- Los textos de información y las normas del portal son borradores pendientes de revisión por un abogado: no se usan con pacientes reales.
- Queda un defecto menor en WebKit (Safari) al escribir la hora a medias, por ejemplo «11:», al crear una cita. No bloquea.

## Verificación

Cifras de Quima, veredicto **APTA** sobre `789f704`:

| Comprobación | Resultado |
|---|---|
| Tests de API | 2465 en verde |
| Tests de web | 799 en verde |

La fusión con `main` previa a publicar (`c533997`) no cambia el contenido respecto a `789f704`: los dos commits tienen el mismo árbol.

La suite `portal-accounts-db` se añade al job `postgres-integration`, y el smoke HTTP recorre preparar la cuenta, dar el código y activar.

**CI de GitHub:** los dos checks (`Typecheck, tests and build` y `PostgreSQL migrations and real HTTP smoke test`) en verde en `main` (`aded9c9`).

**Producción (comunicado, sin acta en el repositorio):** el 28/12/2026 se comprobó que la web y la API publicadas son las de esta entrega. No es un recorrido completo.

### No comprobado

- En producción, el recorrido del criterio de aprobación.
- Un móvil físico y un lector de pantalla.

## Criterio de aprobación

La entrega está implementada y publicada, pero **todavía no está validada**.

- CI en verde en `main`: **cumplido**.
- Web y API publicadas: **cumplido** el 28/12/2026.

Pasará a validada para el piloto demo cuando conste por escrito, en producción y con datos ficticios:

1. preparar una cuenta, dar el código, activarla desde un móvil y entrar en el portal;
2. comprobar que el mismo código no vale una segunda vez;
3. poner una contraseña nueva con otro código;
4. activar la verificación en dos pasos en una cuenta de prueba y seguir trabajando sin volver a entrar;
5. crear y mover una cita con el selector, en ordenador y en móvil.
