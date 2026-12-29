# Roadmap maestro de AsePsico

## Propósito

Este documento es la fuente de verdad sobre la numeración, el alcance y el estado real de los sprints de AsePsico.

La numeración se corresponde con los archivos `SPRINT_X_*.md` incluidos en el repositorio. Las ideas antiguas de "IA clínica", "analítica", "RGPD/hardening" y "despliegue/beta" dejan de ocupar los números 9–12 porque esos números ya fueron utilizados por funcionalidades efectivamente desarrolladas.

## Estados utilizados

- **Implementado**: el código y, cuando aplica, la migración están incorporados.
- **Pruebas incluidas**: existen pruebas automáticas o verificaciones específicas en el repositorio.
- **Ejecución confirmada**: las pruebas indicadas se ejecutaron y existe evidencia documental.
- **BETA**: funcionalidad integrada, pero todavía requiere validación local completa, E2E o endurecimiento antes de piloto.
- **Validado**: existe evidencia suficiente de integración y regresión para el alcance declarado.

## Tabla maestra corregida

| Etapa | Módulo real | Archivo principal | Estado de desarrollo | Evidencia disponible | Estado global |
|---|---|---|---|---|---|
| Base | Arquitectura, autenticación, CSRF, roles y multi-tenant | `docs/ARCHITECTURE.md`, `docs/SECURITY_BASELINE.md` | Implementado | Revisiones de seguridad y suites acumuladas | Parcialmente validado |
| Sprint 1 | Historia clínica | `SPRINT_1_CLINICAL_HISTORY.md` | Implementado | Incluido en suite inicial 13/13 | Validado dentro de regresión |
| Sprint 2 | Plan terapéutico y evolución | `SPRINT_2_PLAN_Y_EVOLUCION.md` | Implementado | Incluido en suite inicial 13/13 | Validado dentro de regresión |
| Sprint 3 | Tareas terapéuticas | `SPRINT_3_TAREAS_TERAPEUTICAS.md` | Implementado | Revisiones de seguridad y regresión | Validado dentro de regresión |
| Sprint 4 | Escalas clínicas | `SPRINT_4_ESCALAS_CLINICAS.md` | Implementado | Incluido en suite inicial 13/13 | Validado dentro de regresión |
| Sprint 5 | Documentos, consentimientos e informes | `SPRINT_5_DOCUMENTOS_CONSENTIMIENTOS_INFORMES.md` | Implementado | Pruebas añadidas; validación local incompleta | BETA |
| Sprint 6 | Facturación y pagos | `SPRINT_6_FACTURACION_Y_PAGOS.md` | Implementado | 25/25 pruebas de seguridad e integración | Validado dentro del alcance probado |
| Sprint 7 | Portal del paciente | `SPRINT_7_PORTAL_DEL_PACIENTE.md` | Implementado | 29/29 pruebas; frontend typecheck superado | Validado con limitaciones documentadas |
| Sprint 8 | Notificaciones y recordatorios | `SPRINT_8_NOTIFICACIONES_RECORDATORIOS.md` | Implementado | 34/34 pruebas; frontend typecheck superado | Validado con limitaciones documentadas |
| Sprint 9 | Ficha clínica unificada | `SPRINT_9_FICHA_CLINICA_UNIFICADA.md` | Implementado | Verificación funcional pendiente de cierre completo | BETA |
| Sprint 10 | Recursos terapéuticos | `SPRINT_10_RECURSOS_TERAPEUTICOS.md` | Implementado | Biblioteca, compartición, portal y auditoría; subida binaria segura pendiente | BETA |
| Sprint 11 | Mensajería estructurada | `SPRINT_11_MENSAJERIA_ESTRUCTURADA.md` | Implementado | 9 suites, 48/48 pruebas | Validado dentro del alcance probado |
| Sprint 12 | Flujo completo de tareas terapéuticas | `SPRINT_12_FLUJO_COMPLETO_TAREAS.md` | Implementado | 10 suites, 52/52 pruebas; E2E manual pendiente | BETA avanzada |
| Sprint 13 | Dashboard profesional y onboarding | `SPRINT_13_DASHBOARD_ONBOARDING.md` | Implementado | 8/8 verificaciones estructurales | BETA |
| Sprint 14 | Exportaciones, backups y preparación para piloto | `SPRINT_14_EXPORTACIONES_BACKUPS_PILOTO.md` | Implementado | 11 suites, 58/58 tests; 12/12 verificaciones; backup/restore real ejecutado | BETA avanzada |
| Sprint 15 | CI con PostgreSQL real y smoke HTTP | `SPRINT_15_CI_POSTGRES_SMOKE.md` | Implementado | `COMPROBACION_EJECUCION_SPRINT_15.md`, `PRUEBA_SPRINT_15_CI_POSTGRES.md` | Ver sección Sprint 15 |
| Sprint 16 | Despliegue del piloto demo (sesión 3, 16–17/10/2026) | `SPRINT_16_DESPLIEGUE_PILOTO_DEMO.md` | Implementado (PR #19–#23 en `main`) | Revisión de Argos; PR #23: `test:security` 1174/1176 sin fallos, web 42/42, e2e Postgres 27/27; CI con 3 checks en verde en cada merge; copia previa restaurada (`pg_restore` código 0) | BETA (solo demo, sin datos reales) |
| Sprint 17 | Acceso excepcional y reserva de citas desde el portal (entrega S4) | Sin documento propio (PR #28) | Implementado (PR #28 en `main`, 19/10/2026); desplegado el 19/10/2026 | Evidencia en el PR #28 (cifras de tests no recogidas en este roadmap); verificaciones en vivo en `postgres-integration`; migraciones de 30 a 33 | BETA (solo demo, sin datos reales) |
| Sprint 18 | Alta en el portal con QR y baja de miembros del equipo (entrega S5) | `SPRINT_18_ALTA_PORTAL_QR_Y_BAJA_MIEMBRO.md` | Implementado (PR #34 en `main`, `346e1fe`); desplegado el 21/10/2026 | Argos aprobado; `test:security` 1448/1448 con PostgreSQL real, web 136/136, smoke y verificaciones en vivo del CI en verde, prueba manual HTTP 21/21; producción de 33 a 37 migraciones con copia previa; comprobaciones posteriores al despliegue sin datos reales | BETA (solo demo, sin datos reales); flujo completo del alta por QR y de la baja en el entorno pendiente |
| Sprint 19 | Salida de Vercel, web estática y arreglos previos al piloto demo (27/10/2026) | `SPRINT_19_SALIDA_VERCEL_Y_ARREGLOS_PREPILOTO.md` | Implementado (PR #43–#47 en `main`, `1930b55`) | CI con los 2 checks en verde en cada PR y en `1930b55`; revisión de seguridad aprobada en #44, #45 y #47 y condiciones C4 incorporadas en #43; cifras de tests por suite no recogidas; ensayo de alta del piloto demo correcto el 27/10 (comunicado, sin acta en el repo) | BETA (solo demo, sin datos reales); comprobación en producción pendiente |
| Sprint 20 | «Mover cita», contraseñas por soporte y cierre de la lista de espera v5 (28–30/10/2026) | `SPRINT_20_MOVER_CITA_Y_CIERRE_LISTA_ESPERA.md` | Implementado (PR #48–#52 en `main`, `4057655`); sin migraciones | PR #51: 1695 tests de seguridad con PostgreSQL real y 241 de web, build y punta a punta en verde; CI con los 2 checks en verde en el último commit de cada PR y en `4057655`; revisión de seguridad aprobada en #51 y #52 y condiciones incorporadas en #50; botón de mover cita presente en la web publicada (solo `GET`) | BETA (solo demo, sin datos reales) |
| Sprint 21 | Avisos al equipo, lista de espera v6, privacidad de la web y recepción sin datos del proceso clínico (02–08/11/2026) | `SPRINT_21_AVISOS_LISTA_ESPERA_V6_Y_RECEPCION.md` | Implementado (PR #54–#60 en `main`, `18dcec7`); migración 40 aplicada en producción el 07/11/2026 | #54: integración con BD real 80/80; #55: web 271/271; #58: 1721 tests de seguridad (06/11); sin recuentos para #56, #57, #59 y #60; CI con los 2 checks en verde en el último commit de cada PR y en `18dcec7`; revisión de seguridad aprobada en #54, #55, #58 y #59; smoke 9b con `ASSISTANT` en el CI | BETA (solo demo, sin datos reales); comprobación en producción con una cuenta de recepción pendiente |
| Sprint 22 | Citas periódicas (22/12/2026) | `SPRINT_22_CITAS_PERIODICAS.md` | Implementado (PR #85 en `main`, `f21a697`, 22/12/2026) y publicado; migración 47 aplicada en producción el 23/12/2026 | En local: 2287 tests de API con PostgreSQL real, 523 de web, typecheck, build y smoke en verde; 76 comprobaciones HTTP y 56 de navegador; revisión de seguridad aprobada; CI con los 2 checks en verde en la PR y en `f21a697` | BETA (solo demo, sin datos reales); comprobación en producción pendiente |
| Sprint 23 | Portal con código QR en consulta, verificación en dos pasos y selector de fecha y hora (28/12/2026) | `SPRINT_23_PORTAL_QR_Y_SELECTOR_DE_FECHA.md` | Implementado (PR #92 en `main`, `aded9c9`, 28/12/2026) y publicado; sin migraciones | 2465 tests de API y 799 de web en verde; revisión de seguridad aprobada; CI con los 2 checks en verde en `aded9c9` | BETA (solo demo, sin datos reales); recorrido en producción pendiente |

## Evidencia acumulada relevante

### Seguridad e integración

- Sprint 6: **25/25** pruebas.
- Sprint 7: **29/29** pruebas.
- Sprint 8: **34/34** pruebas.
- Puerta de calidad posterior al Sprint 8: **39/39** pruebas.
- Sprint 11: **48/48** pruebas.
- Sprint 12: **52/52** pruebas.
- Sprint 14: **11 suites, 58/58 tests y 0 fallos**.
- Sprint 16 (PR #23, cambio de contraseña): `test:security` **1174/1176 sin fallos**, web **42/42**, e2e con PostgreSQL **27/27**; tres checks del CI en verde en cada merge.
- Sprint 18 (entrega S5): `test:security` con PostgreSQL real **1448/1448**, web **136/136**, smoke HTTP y verificaciones en vivo del CI en verde, prueba manual HTTP **21/21**.
- Sprint 19 (PR #43–#47): `Typecheck, tests and build` y `PostgreSQL migrations and real HTTP smoke test` en verde en cada PR y en `1930b55`. Sin recuentos por suite.
- Sprint 20 (PR #48–#52): según el PR #51, **1695** tests de seguridad con PostgreSQL real y **241** de web, build y punta a punta en verde. Dos checks del CI en verde en el último commit de cada PR y en el merge `4057655` (30/10/2026). Sin recuentos para #48, #50 y #52.
- Sprint 21 (PR #54–#60): según las descripciones de los PR, #54 con integración con base de datos real **80/80** y `test:security` sin fallos; #55 con web **271/271** e integración **80/80**; #58 con **1721** tests de seguridad (06/11, los de base de datos en el CI). Dos checks del CI en verde en el último commit de cada PR y en el merge `18dcec7` (consulta del 08/11/2026). Sin recuentos para #56, #57, #59 y #60.
- Sprint 22 (citas periódicas, PR #85): sobre `b0f60ea`, **102 suites y 2287 tests** de API con PostgreSQL real, **40 suites y 523 tests** de web, typecheck, build y smoke en verde, **76** comprobaciones HTTP y **56** de navegador. Tras los dos últimos textos de pantalla (`4e56553`), typecheck, 523 tests de web y build en verde. Dos checks del CI en verde en el último commit de la PR (`970412a`), en la fusión `f21a697` y en `main` a 28/12/2026 (`734840c`).
- Sprint 23 (portal con código QR, PR #92): sobre `789f704`, **2465** tests de API y **799** de web en verde. Dos checks del CI en verde en la fusión `aded9c9` (28/12/2026).

### Backup y restauración

El proceso de backup y restauración ya no figura como pendiente absoluto:

- PostgreSQL 16 real utilizado.
- 14 migraciones SQL aplicadas.
- 27 tablas restauradas.
- Huella de origen y restauración con **0 diferencias**.
- Paciente de prueba verificado después de `pg_restore`.
- Bug del script `test-backup-restore.sh` detectado y corregido durante la ejecución real.

Evidencia: `PRUEBA_3B_BACKUP_RESTORE_EJECUTADO.md`.

Pendiente posterior: repetir la prueba con un volumen de datos representativo y medir tiempos de recuperación.

### Refactorización del dominio de pacientes

El antiguo `patients.service.ts` de más de 1.000 líneas fue dividido en servicios especializados:

- acceso clínico;
- núcleo de pacientes;
- historia y objetivos;
- tareas;
- escalas;
- documentos, consentimientos e informes;
- fachada de compatibilidad.

Evidencia: `PRUEBA_4_REFACTORIZACION_PATIENTS_SERVICE.md`.

## Detalle por sprint

### Sprint 1 — Historia clínica

Historia clínica privada por paciente, con acceso restringido, auditoría y persistencia.

### Sprint 2 — Plan terapéutico y evolución

Objetivos terapéuticos, prioridades, estados, fechas y línea temporal clínica.

### Sprint 3 — Tareas terapéuticas

Primera versión de tareas entre sesiones, estados, asociación con objetivos y seguimiento.

### Sprint 4 — Escalas clínicas

PHQ-9, GAD-7 y WHO-5, cálculo de puntuaciones, evolución y alertas prudentes.

### Sprint 5 — Documentos, consentimientos e informes

Gestión documental, consentimientos y generación de informes con trazabilidad.

### Sprint 6 — Facturación y pagos

Facturas, emisión, pagos parciales, reversión, idempotencia y resumen económico.

### Sprint 7 — Portal del paciente

Cuenta independiente, citas, tareas, consentimientos y facturas sin exponer narrativa clínica privada.

### Sprint 8 — Notificaciones y recordatorios

Bandejas, preferencias, recordatorios, deduplicación, auditoría y preparación de canales externos.

### Sprint 9 — Ficha clínica unificada

Centro operativo del paciente con resumen, próxima acción, sesiones, objetivos, tareas, escalas y actividad reciente.

### Sprint 10 — Recursos terapéuticos

Biblioteca reutilizable, compartición por paciente, retirada de acceso e integración con portal.

Pendiente para piloto: subida binaria privada a MinIO, antivirus, límites de tamaño y URLs temporales.

### Sprint 11 — Mensajería estructurada

Conversaciones asíncronas profesional-paciente, límites visibles, cierres, archivo, no leídos y notificaciones prudentes.

### Sprint 12 — Flujo completo de tareas

Borrador, asignación, progreso, entrega, revisión, solicitud de cambios, finalización y plantillas.

### Sprint 13 — Dashboard y onboarding

Agenda diaria, pendientes, mensajes, pacientes sin próxima cita y checklist de puesta en marcha.

### Sprint 14 — Exportaciones, backups y preparación para piloto

Exportación por paciente y workspace, centro de datos, scripts operativos, runbook y validación real de backup/restore.

## Trabajo posterior al Sprint 14

Los siguientes bloques dejan de estar numerados como Sprints 9–12. Se consideran una nueva fase posterior al roadmap funcional ya ejecutado.

### Sprint 15 — CI con PostgreSQL real

Estado: **implementado; pendiente de primera ejecución verde en GitHub Actions**.

Incluye:

- servicio `postgres:16-alpine` dentro de GitHub Actions;
- instalación limpia con `npm ci`;
- `db:generate`;
- migraciones reales mediante `prisma migrate deploy`;
- seed de una cuenta controlada;
- arranque real de la API NestJS;
- comprobación de `GET /api/v1/health`;
- smoke test HTTP completo con persistencia;
- publicación de logs cuando el job falla;
- job separado de calidad con typecheck, tests de seguridad, unit tests y build.

El sprint solo se marcará como validado cuando ambos jobs aparezcan en verde en GitHub Actions.

### Entre el Sprint 15 y el Sprint 16 (sin documento de sprint propio)

Fusionados en `main` los PR #5–#18: correcciones de seguridad (escrituras acotadas por workspace, ciclo de vida de pacientes, portal, MFA, `TRUST_PROXY`, cifrado de campos clínicos, exposición de motivo de consulta y procesos), acceso clínico E1, importación de pacientes, web pública y lista de espera propia. Su detalle vive en los PR y en `docs/SECURITY_BASELINE.md`; no tienen documento `SPRINT_X_*.md` y no se marcan aquí como validados.

### Sprint 16 — Despliegue del piloto demo (sesión 3)

Estado: **Implementado; BETA solo para demo (sin datos de pacientes reales)**.

Incluye en `main`: registro por invitación, condiciones `demo-1.1`, marcas `isDemo` con seed y purga del espacio demo, web de registro, condiciones y aviso de entorno demo, control de cobros, citas entre profesionales, login sin credenciales de ejemplo, web pública con formulario propio de lista de espera, calculadora, rediseño visual y cambio de contraseña de los profesionales (PR #23). Migraciones de 27 a 30. El CLI `users:set-password` queda fuera de `main` a propósito (se ejecuta desde un clon).

Ejecutado en el entorno (16/10/2026): rotación de la contraseña del titular con 0 sesiones activas, cambio de plan de la base de datos con copia previa (31 tablas) restaurada con `pg_restore` código 0, variables `LEGAL_TITULAR_*` y `DEMO_ENVIRONMENT`, condiciones aceptadas, espacio demo con 10 pacientes ficticios, registro cerrado verificado, web estática con 6 cabeceras de seguridad y sin cookies, y C3 (logs del proveedor) cerrada por Lex Psi.

Pendiente antes de invitar a nadie:

- revisión operativa del espacio demo antes de la primera invitación (pendiente);
- backlog de Argos: invalidar access tokens tras cambiar la contraseña (`tokenVersion`/`passwordChangedAt`; **resuelto en el Sprint 18, desplegado el 21/10/2026**) y `RegisterDto` con `MaxUtf8Bytes(72)`/`MinChars(12)`;
- plan de la API: decisión pendiente (la API tarda unos 72 s en despertar tras un rato sin uso; la base de datos tiene desde el 16/10/2026 copias del proveedor y copias propias cifradas);
- salida de Vercel: **hecha el 26/10/2026** (web en Render Static Site, `app.asepsico.es`); export estático en `main` con el PR #43 (Sprint 19) y proyecto de Vercel **borrado el 27/10/2026** (comunicado, sin acta en el repo);
- acceso excepcional: **en `main` y desplegado con el Sprint 17** (19/10/2026).

### Sprint 17 — Acceso excepcional y reserva de citas desde el portal (entrega S4)

Estado: **Implementado y desplegado el 19/10/2026; BETA solo para demo (sin datos de pacientes reales)**.

Fusionado en `main` con el PR #28 (`feat/s4-integracion`): acceso excepcional a la historia clínica (API y web, con registro y avisos) y reserva de citas desde el portal del paciente (disponibilidad del profesional, huecos, solicitudes, bandeja y "Pedir cita"), más las verificaciones en vivo de ambas en el job `postgres-integration` del CI. Migraciones de 30 a 33. No tiene documento `SPRINT_X_*.md` propio: el detalle vive en el PR y en `docs/SECURITY_BASELINE.md`, y las cifras de tests de esta entrega no se recogen aquí.

### Sprint 18 — Alta en el portal con QR y baja de miembros del equipo (entrega S5)

Estado: **Implementado y desplegado el 21/10/2026; BETA solo para demo (sin datos de pacientes reales)**. Documento: `SPRINT_18_ALTA_PORTAL_QR_Y_BAJA_MIEMBRO.md`.

Despliegue (21/10/2026, hacia las 21:40): PR #34 (`docs/s5`, `a0c30e9`; merge `346e1fe`). Producción de 33 a 37 migraciones, con copia previa y ensayo previo de las migraciones sobre esa copia restaurada. Comprobaciones posteriores, sin datos reales: `health` correcto, las 4 rutas nuevas protegidas responden 401, la ruta pública del QR responde 202 genérico con un token inventado, una activación inválida responde 400 y el entorno sigue marcado como demo. El Jefe revisó las pantallas nuevas. **No consta todavía** la prueba en el entorno del alta por QR de principio a fin ni de la baja de un miembro con su `SESSION_REVOKED` (criterio de aprobación del documento del sprint).

Incluye: alta del paciente en el portal con el QR fijo de cada profesional (solicitud pendiente cifrada, bandeja «Altas del portal», vincular/crear/rechazar/rechazo masivo, confirmación 409 con `confirmWarnings`, enlace de activación de 72 h entregado solo en persona, 18 años mínimo con QR y purga automática a los 14 días); baja de miembros (`REMOVED`, `tokenVersion` y 401 `SESSION_REVOKED`, reasignación o «decidir después», avisos a OWNER/ADMIN y notas internas del anterior archivadas sin vía de lectura); pantallas web y cabeceras `no-referrer`/`noindex`. Migraciones de 33 a 37, todas aditivas.

Pendiente:

- **antes de pacientes reales:** endpoint público con los datos del responsable (H1) y revisión por abogado de los textos v1.0 del alta;
- **antes de que un cliente real se dé de baja:** exportación clínica completa (H1), con las notas internas archivadas;
- producto: lectura de notas archivadas por acceso excepcional, reincorporación de miembros y aviso «Próxima cita» en citas sin reasignar.

### Correcciones desplegadas el 21/10/2026 (sin documento de sprint propio)

- PR #31 (`18f7813`): interruptor de la reserva desde el portal con el estilo de Ajustes > Equipo y campo del código MFA sin autorrelleno.
- PR #32 (`babe7c2`): el campo del código MFA solo acepta lo que teclea o pega la persona (Safari).
- PR #33 (`4695ef7`): la web pública despierta la API al cargar y el formulario de la lista de espera aguanta el arranque en frío (antes se rendía a los 30 s y la API tarda unos 72 s en despertar).

Fusionados en `main` el 20 y el 21/10 y desplegados el 21/10. Sus cifras de tests viven en cada PR y no se recogen aquí.

### Entre el Sprint 18 y el Sprint 19 (sin documento de sprint propio)

Fusionados en `main` del 21 al 24/10 los PR #35–#42: aviso y política `lista-espera-v4` de la lista de espera, SEO de la landing, arreglos de la pantalla de tareas, puertos SMTP alternativos y panel privado de la lista de espera (PLATFORM_ADMIN). Su detalle vive en los PR y en `docs/SECURITY_BASELINE.md`; no se marcan aquí como validados.

### Sprint 19 — Salida de Vercel, web estática y arreglos previos al piloto demo (27/10/2026)

Estado: **Implementado (PR #43–#47 en `main`, `1930b55`); BETA solo para demo (sin datos de pacientes reales)**. Documento: `SPRINT_19_SALIDA_VERCEL_Y_ARREGLOS_PREPILOTO.md`.

- **#43:** la web de la app es un export estático (Render Static Site, `app.asepsico.es`) que llama directamente a la API, sin proxy de Vercel; rutas con id en la query y validadas; CSP con hashes por página; cookies de sesión host-only con limpieza de las antiguas; portal del paciente arreglado (`csrf_token` con `COOKIE_DOMAIN`, antes 403 desde `app.`).
- **#44 y #45 (arreglos P0 antes del piloto):** cobros nuevos con `COB-`; marca «[Ejemplo ficticio]» en las escalas del espacio demo; portal sin preferencias de avisos por correo o SMS; «Primeros pasos» con 3 pasos; texto de subida de archivos; formulario de cita con estilos; ejemplo de notas no clínico.
- **#46:** política de privacidad para profesionales `demo-1.2` (en vigor desde el 27/10/2026, sin Vercel).
- **#47:** teléfono obligatorio en la lista de espera con la política `lista-espera-v5` (cifrado, borrado solo del teléfono, CLI `waitlist:set-phone`), botón «Acceder» en la landing y teléfono en el panel. Migración aditiva `20261027201255_waitlist_phone`.

En el entorno (comunicado, sin acta en el repo): proyecto de Vercel borrado y ensayo de alta completo del piloto demo correcto el 27/10/2026.

Pendiente: comprobación en producción de los criterios del documento del sprint; capturas del manual del piloto con las pantallas nuevas; procedimiento de restablecimiento de contraseña y MFA por soporte; riesgo M1 de `TRUST_PROXY` antes del primer paciente real; que la API genere las URL en el formato nuevo.

### Sprint 20 — «Mover cita», contraseñas por soporte y cierre de la lista de espera v5 (28–30/10/2026)

Estado: **Implementado (PR #48–#52 en `main`, `4057655`); BETA solo para demo (sin datos de pacientes reales)**. Documento: `SPRINT_20_MOVER_CITA_Y_CIERRE_LISTA_ESPERA.md`.

- **#48:** pruebas pendientes del Sprint 19 (portal sin preferencias de avisos, CSRF del borrado del teléfono, transición de cookies con base de datos obligatoria en el CI).
- **#49:** documento del Sprint 19 y roadmap.
- **#50:** CLI `users:set-password` para restablecer contraseña y MFA por soporte (solo cuentas demo por defecto; cierra las sesiones abiertas y audita sin secretos).
- **#51:** «Mover cita» (`PATCH /sessions/:id/reschedule`, contrato en `docs/SESSION_RESCHEDULE_API.md`) con botón «Cambiar fecha u hora» en la agenda y en el detalle de la cita; aviso al paciente solo dentro de su portal, sin correo ni SMS; «Nueva cita» abre el formulario y «Tareas por revisar» lleva a las tareas entregadas.
- **#52:** la lista de espera solo acepta la política `lista-espera-v5`; v1–v4 responden `WAITLIST_POLICY_VERSION_RETIRED`.

Pendiente: comprobación en producción de mover cita (movimiento, aviso en el portal, 403 sobre la cita de otro profesional) y del CLI sobre una cuenta demo; criterios del Sprint 19 aún abiertos; riesgo M1 de `TRUST_PROXY` antes del primer paciente real.

### Sprint 21 — Avisos al equipo, lista de espera v6, privacidad de la web y recepción sin datos del proceso clínico (02–08/11/2026)

Estado: **Implementado (PR #54–#60 en `main`, `18dcec7`); BETA solo para demo (sin datos de pacientes reales)**. Documento: `SPRINT_21_AVISOS_LISTA_ESPERA_V6_Y_RECEPCION.md`.

- **#54 y #55:** avisos en la app al personal cuando cambia una cita (`docs/STAFF_NOTIFICATIONS_API.md`), campana, bloque «Cambios de agenda» en «Mi jornada» y aviso «Tu cita ha cambiado» arriba en el portal; sin correo ni SMS; sin migración.
- **#56 y #60:** apartado 3.3 de `/privacidad/` sobre los contactos que inicia el proyecto (email, Instagram, WhatsApp, LinkedIn y contactos presentados). Textos de Lex Psi (IA) sin revisión de abogado.
- **#57:** mejoras de conversión de la landing («Quiénes somos», «Qué pasa después de apuntarte») y PDF descargable «Mapa de tu semana de consulta», sin pedir email.
- **#58:** lista de espera `lista-espera-v6` con preferencia de contacto y teléfono opcional (migración 40); la v5 se acepta en transición hasta el 12/11/2026.
- **#59:** recepción (`ASSISTANT`) sin metadatos del proceso clínico en agenda, citas y fichas; smoke 9b con `ASSISTANT` exigido en el CI.
- **Operación:** la API del piloto demo pasa a un plan de pago de Render sin suspensión por inactividad (07/11/2026).

Pendiente: retirar la v5 el 13/11/2026 (paso 14); fusionar y publicar los emails al equipo con la privacidad para profesionales `demo-1.3` (rama `feat/email-staff-web`, prevista el 09/11/2026; riesgos B2 y B4 abiertos antes de los emails a pacientes); filtro y más de 100 citas en la agenda de recepción; pantalla de importación de pacientes; retención de los avisos del personal; comprobación en producción con una cuenta de recepción; revisión por abogado de los textos de privacidad.

### Entre el Sprint 21 y el Sprint 22 (sin documento de sprint propio)

Fusionados en `main` del 08/11 al 22/12 los PR #61–#84. Su detalle y sus cifras viven en cada PR y no se marcan aquí como validados. Entre otros: avisos por email al equipo (#63), lista de espera v7 y retirada de la v5 y la v6 (#64 y #69), espacio de prueba con pacientes inventados y su guía (#67 y #81), agenda semanal (#78), recordatorios en el espacio de prueba y «Preparar la sesión» (#83) y arreglos de las citas del portal (#82 y #84). Con ellos quedan cerrados los pendientes del Sprint 21 sobre la retirada de la v5 y la fusión de los emails al equipo.

### Sprint 22 — Citas periódicas (22/12/2026)

Estado: **Implementado (PR #85 en `main`, `f21a697`, 22/12/2026) y publicado**. BETA solo para demo (sin datos de pacientes reales). Documento: `SPRINT_22_CITAS_PERIODICAS.md`.

- Crear de una vez de 2 a 26 citas, semanales o quincenales, con vista previa. Las fechas que chocan no se crean ni se sustituyen.
- Mover o cancelar «solo esta» o «esta y las siguientes», solo con el profesional de la cita. Si al mover alguna de las siguientes no cabe, no se mueve ninguna hasta aceptarlo.
- Al mover o cancelar, un solo aviso al paciente en su portal, sin correo. El portal enseña hasta 60 próximas citas.
- Migración aditiva `20261222132826_citas_periodicas`, aplicada en producción el 23/12/2026 (código publicado el 22/12/2026).

Pendiente: recorrido completo en producción con datos ficticios; comprobación en Safari, Firefox y un móvil físico, y con lector de pantalla. No tiene en cuenta los bloqueos de disponibilidad, como las vacaciones (la vista previa lo avisa).

### Entre el Sprint 22 y el Sprint 23 (sin documento de sprint propio)

Fusionados en `main` del 23 al 28/12/2026. El detalle vive en cada PR; no se marcan aquí como validados.

- **#86 (23/12, `ed7a6ab`):** privacidad de las notas internas al dar de baja a un profesional. Migración `20261222163423_resumen_interno_profesional_anterior`.
- **#87 (23/12, `0742f19`):** privacidad en la exportación del centro y en el registro de cambios.
- **#88 (24/12, `47996c9`):** arreglos de guardado en mensajes, agenda, notas e historia clínica.
- **#89 (24/12, `fc2b472`):** mensajes, panel y portal: más protección y enlaces correctos.
- **#90 (25/12, `e14f311`):** web: móvil (botón «Más» y «Cerrar sesión»), mensajes, historia clínica y cobros.
- **#91 (28/12, `734840c`):** mejoras de sesión en la aplicación y el portal, con cookie CSRF propia del portal, y registro de cobros.

### Sprint 23 — Portal con código QR, verificación en dos pasos y selector de fecha y hora (28/12/2026)

Estado: **Implementado (PR #92 en `main`, `aded9c9`, 28/12/2026) y publicado**. BETA solo para demo (sin datos de pacientes reales). Documento: `SPRINT_23_PORTAL_QR_Y_SELECTOR_DE_FECHA.md`.

- El equipo prepara la cuenta del portal; el código lo da en persona solo quien trata al paciente, que elige su propia contraseña. Un solo uso y 1 hora.
- Al activar la verificación en dos pasos, el segundo factor, los códigos de recuperación y la sesión nueva se guardan en la misma operación.
- Selector propio de fecha y hora al crear, repetir y mover citas, y detalles del móvil. Sin migraciones.

Pendiente: recorrido completo en producción con datos ficticios, un móvil físico y un lector de pantalla. Antes de pacientes reales, revisión legal de los textos del portal.

### Fase B — Hardening RGPD y preparación jurídica

Pendiente de definición y revisión especializada:

- DPIA;
- DPA y subencargados;
- conservación y bloqueo;
- derechos de acceso, rectificación y portabilidad;
- MFA;
- sesiones revocables (revalidación en cada petición con `tokenVersion` y membresía activa implementada en el Sprint 18 y desplegada el 21/10/2026);
- inventario de tratamientos;
- procedimiento de brechas.

### Fase C — Estabilización prepiloto

- instalación limpia reproducible;
- typecheck completo;
- builds de Nest y Next;
- E2E en navegador;
- accesibilidad de flujos críticos;
- observabilidad sin contenido clínico;
- prueba de restauración con volumen representativo;
- revisión independiente de seguridad.

### Fase D — Funcionalidades futuras sujetas a evidencia

Sin numeración reservada hasta nueva decisión del CEO:

- analítica de producto y gestión;
- IA clínica asistida;
- integraciones externas;
- funciones avanzadas para clínicas.

Estas funcionalidades no deben introducirse antes de cerrar la estabilización y demostrar necesidad mediante piloto.

## Regla de mantenimiento

Cuando se cierre un sprint o una fase:

1. El nombre de la tabla debe coincidir con el archivo real.
2. El estado debe reflejar evidencia ejecutada, no intención.
3. Una funcionalidad BETA no se marca como validada sin pruebas suficientes.
4. Las ideas futuras no deben reutilizar números ya ocupados.
5. Cualquier renumeración requiere actualizar tabla, secciones y nombres de archivo de forma conjunta.
